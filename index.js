/* ==========================================================================
   Cai Header Bar v1.14.0 — SillyTavern / TauriTavern Extension
   - #cai-top-header is mounted inside #top-settings-holder (absolute, inset 0),
     so it inherits TauriTavern's native top coordinate. We never touch `top`,
     never add safe-area insets (the iOS host already removed them).
   - The header hides itself whenever the native menu/drawers are in use, so
     drawers are never trapped under it.
   - "+" opens a tray showing ST's real Chat Options / Extensions triggers.
   - A c.ai-style play button under the character avatar reads the message aloud
     with Gemini TTS, through TauriTavern's own routes (Vertex AI, Google AI Studio or OpenRouter).
   - Bundled local fonts (no external font links): Open Sans (c.ai) / Fira Sans
     (Lion original).
   ========================================================================== */

(() => {
    const EXT_KEY = 'cai_header_bar';
    const DEFAULT_SETTINGS = {
        enabled: true,
        showAvatar: true,
        mergeLeftButtons: true,
        placeholderMode: 'en', // 'en' | 'zh' | 'hide'
        fontMode: 'cai', // 'cai' (Open Sans) | 'lion' (Fira Sans) | 'theme' (leave theme font alone)
        readAloud: true,
        listenFirst: false, // blur new replies until tapped
        autoVoice: 'off', // in listening mode, per new reply: 'off' | 'prepare' | 'play'
        readService: 'aistudio', // 'aistudio' | 'vertex' | 'openrouter'
        readModel: '3.8', // '3.8' | '3.1'
    };
    const FONT_CLASSES = {
        cai: 'cai-font-open-sans',
        lion: 'cai-font-fira-sans',
    };

    let menuOpen = false;
    let leftPopupOpen = false;
    let drawerObserver = null;
    let placeholderObserver = null;
    let applyingPlaceholder = false;
    let initialized = false;
    let originalConnectedText = null;
    let originalPlaceholder = null;

    function getCtx() {
        return window.SillyTavern?.getContext?.() || null;
    }

    function getSettings() {
        const ctx = getCtx();
        if (!ctx || !ctx.extensionSettings) {
            return { ...DEFAULT_SETTINGS };
        }
        if (!ctx.extensionSettings[EXT_KEY] || typeof ctx.extensionSettings[EXT_KEY] !== 'object') {
            ctx.extensionSettings[EXT_KEY] = { ...DEFAULT_SETTINGS };
        }
        const s = ctx.extensionSettings[EXT_KEY];
        for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
            if (s[k] === undefined) {
                s[k] = v;
            }
        }
        return s;
    }

    function saveSettings() {
        const ctx = getCtx();
        if (typeof ctx?.saveSettingsDebounced === 'function') {
            ctx.saveSettingsDebounced();
        }
    }

    function resolveIdentity() {
        const ctx = getCtx();
        if (!ctx) {
            return { name: '', displayName: 'TauriTavern', avatarUrl: '', isGroup: false };
        }

        if (ctx.groupId && Array.isArray(ctx.groups)) {
            const group = ctx.groups.find((g) => String(g.id) === String(ctx.groupId));
            if (group) {
                const name = group.name || 'Group Chat';
                return { name, displayName: name, avatarUrl: group.avatar_url || '', isGroup: true };
            }
        }

        const chid = ctx.characterId;
        if (
            chid !== undefined &&
            chid !== null &&
            chid !== '' &&
            Array.isArray(ctx.characters) &&
            ctx.characters[chid]
        ) {
            const ch = ctx.characters[chid];
            let avatarUrl = '';
            if (ch.avatar && ch.avatar !== 'none') {
                if (typeof ctx.getThumbnailUrl === 'function') {
                    avatarUrl = ctx.getThumbnailUrl('avatar', ch.avatar);
                } else {
                    avatarUrl = `/characters/${encodeURIComponent(ch.avatar)}`;
                }
            }
            const name = ch.name || ctx.name2 || 'Character';
            return { name, displayName: name, avatarUrl, isGroup: false };
        }

        return { name: '', displayName: 'Characters', avatarUrl: '', isGroup: false };
    }

    function hasOpenDrawer() {
        return Boolean(document.querySelector('#top-settings-holder .drawer-content.openDrawer'));
    }

    function setMenuOpen(open) {
        menuOpen = Boolean(open);
        document.body.classList.toggle('cai-header-menu-open', menuOpen);
    }

    /* ---------------- "+" tray ----------------
       The "+" no longer proxies clicks. It opens a small tray that shows ST's REAL
       #options_button / #extensionsMenuButton, so the user taps the native triggers
       directly (exactly like with merging turned off). Proxying a programmatic
       .click() made the Chat Options menu flash and close on iOS. */

    function setLeftPopupOpen(open) {
        leftPopupOpen = Boolean(open);
        document.body.classList.toggle('cai-left-tray-open', leftPopupOpen);
        const btn = document.getElementById('cai-left-merged-btn');
        if (btn) {
            btn.classList.toggle('is-open', leftPopupOpen);
            btn.setAttribute('aria-expanded', String(leftPopupOpen));
        }
    }

    let drawerCloseTimer = 0;
    // ST closes the old drawer, waits `animation_duration`, then opens the new one when you
    // switch drawers. Debounce the "all closed" state so the c.ai bar doesn't flash in between.
    const DRAWER_CLOSE_SETTLE_MS = 380;

    function syncDrawerState() {
        const open = hasOpenDrawer();

        if (open) {
            clearTimeout(drawerCloseTimer);
            drawerCloseTimer = 0;
            document.body.classList.add('cai-header-drawer-open');
            return;
        }

        if (!document.body.classList.contains('cai-header-drawer-open') || drawerCloseTimer) {
            return;
        }

        drawerCloseTimer = setTimeout(() => {
            drawerCloseTimer = 0;
            if (hasOpenDrawer()) return;
            document.body.classList.remove('cai-header-drawer-open');
            // Drawer really closed → return to the c.ai title bar.
            setMenuOpen(false);
        }, DRAWER_CLOSE_SETTLE_MS);
    }

    /* ---------------- Placeholder ---------------- */

    function computePlaceholder(name, mode) {
        if (mode === 'hide') return '';
        if (mode === 'zh') {
            return name ? `给 ${name} 发消息` : '发消息';
        }
        return name ? `Message ${name}...` : 'Message...';
    }

    function isDisconnected() {
        return Boolean(document.getElementById('send_form')?.classList.contains('no-connection'));
    }

    function rememberOriginalPlaceholder(textarea) {
        if (originalConnectedText === null) {
            originalConnectedText = textarea.getAttribute('connected_text') || '';
            originalPlaceholder = textarea.placeholder || '';
        }
    }

    function updatePlaceholder() {
        const textarea = document.getElementById('send_textarea');
        if (!textarea) return;

        const settings = getSettings();
        if (!settings.enabled) return;

        rememberOriginalPlaceholder(textarea);
        const { name } = resolveIdentity();
        const desired = computePlaceholder(name, settings.placeholderMode);

        applyingPlaceholder = true;
        try {
            // ST copies `connected_text` into the placeholder whenever the API connects.
            textarea.setAttribute('connected_text', desired);
            // Keep ST's "Not connected to API!" warning visible while offline.
            if (!isDisconnected() && textarea.placeholder !== desired) {
                textarea.placeholder = desired;
            }
        } finally {
            applyingPlaceholder = false;
        }
    }

    function restorePlaceholder() {
        const textarea = document.getElementById('send_textarea');
        if (!textarea || originalConnectedText === null) return;
        applyingPlaceholder = true;
        try {
            textarea.setAttribute('connected_text', originalConnectedText);
            if (!isDisconnected()) {
                textarea.placeholder = originalConnectedText || originalPlaceholder;
            }
        } finally {
            applyingPlaceholder = false;
        }
    }

    function observePlaceholder() {
        const textarea = document.getElementById('send_textarea');
        if (!textarea || placeholderObserver) return;

        placeholderObserver = new MutationObserver(() => {
            if (applyingPlaceholder) return;
            if (!getSettings().enabled) return;
            updatePlaceholder();
        });
        placeholderObserver.observe(textarea, {
            attributes: true,
            attributeFilter: ['placeholder'],
        });
    }

    /* ---------------- Header ---------------- */

    function updateHeader() {
        const settings = getSettings();
        if (!settings.enabled) return;

        const nameEl = document.getElementById('cai-header-name');
        const avatarEl = document.getElementById('cai-header-avatar');
        const { displayName, avatarUrl } = resolveIdentity();

        if (nameEl) {
            nameEl.textContent = displayName;
        }

        if (avatarEl) {
            if (settings.showAvatar && avatarUrl) {
                if (avatarEl.getAttribute('src') !== avatarUrl) {
                    avatarEl.src = avatarUrl;
                }
                avatarEl.style.display = 'block';
            } else {
                avatarEl.removeAttribute('src');
                avatarEl.style.display = 'none';
            }
        }

        updatePlaceholder();
    }

    function applyFontMode(settings, active) {
        for (const cls of Object.values(FONT_CLASSES)) {
            document.body.classList.remove(cls);
        }
        const cls = FONT_CLASSES[settings.fontMode];
        if (active && cls) {
            document.body.classList.add(cls);
        }
    }

    function applyEnabledState() {
        const settings = getSettings();
        const active = Boolean(settings.enabled);
        document.body.classList.toggle('cai-header-active', active);
        document.body.classList.toggle('cai-merge-left-buttons', active && Boolean(settings.mergeLeftButtons));
        document.body.classList.toggle('cai-hide-placeholder', active && settings.placeholderMode === 'hide');
        document.body.classList.toggle('cai-read-aloud', active && Boolean(settings.readAloud));
        applyFontMode(settings, active);
        if (!active || !settings.readAloud) {
            stopReading();
        }
        updateVeil();

        if (!active) {
            setMenuOpen(false);
            setLeftPopupOpen(false);
            clearTimeout(drawerCloseTimer);
            drawerCloseTimer = 0;
            document.body.classList.remove('cai-header-drawer-open');
            restorePlaceholder();
        } else {
            updateHeader();
            syncDrawerState();
        }
    }

    /**
     * Opens the character drawer and switches it to a sub-page.
     * @param {'list'|'current'} target
     */
    function openCharacterPanel(target) {
        setLeftPopupOpen(false);
        setMenuOpen(true);

        const panel = document.getElementById('right-nav-panel');
        const alreadyOpen = Boolean(panel?.classList.contains('openDrawer'));
        if (!alreadyOpen) {
            const toggle = document.querySelector('#rightNavHolder > .drawer-toggle') ||
                document.getElementById('rightNavDrawerIcon');
            toggle?.click();
        }

        // `<` → character list; avatar/name → current character card (ST handles groups in the same button).
        const { name } = resolveIdentity();
        const pageButton = target === 'current' && name
            ? document.getElementById('rm_button_selected_ch')
            : document.getElementById('rm_button_characters');
        pageButton?.click();
    }

    function createHeaderDom() {
        const holder = document.getElementById('top-settings-holder');
        if (!holder || document.getElementById('cai-top-header')) return;

        const header = document.createElement('header');
        header.id = 'cai-top-header';
        header.setAttribute('aria-label', 'Character Header');
        header.innerHTML = `
            <button type="button" id="cai-header-back" class="cai-header-btn" aria-label="Characters" title="Characters">
                <i class="fa-solid fa-chevron-left"></i>
            </button>
            <button type="button" id="cai-header-identity" class="cai-header-identity" aria-label="Current Character">
                <img id="cai-header-avatar" class="cai-header-avatar" alt="" />
                <span id="cai-header-name" class="cai-header-name">Characters</span>
            </button>
            <button type="button" id="cai-header-menu" class="cai-header-btn" aria-label="Open SillyTavern Menu" title="Open Menu">
                <i class="fa-solid fa-ellipsis"></i>
            </button>
        `;

        holder.appendChild(header);

        const avatarEl = header.querySelector('#cai-header-avatar');
        avatarEl.addEventListener('error', () => {
            avatarEl.style.display = 'none';
        });

        header.querySelector('#cai-header-back').addEventListener('click', (e) => {
            e.stopPropagation();
            openCharacterPanel('list');
        });

        header.querySelector('#cai-header-identity').addEventListener('click', (e) => {
            e.stopPropagation();
            openCharacterPanel('current');
        });

        header.querySelector('#cai-header-menu').addEventListener('click', (e) => {
            e.stopPropagation();
            setLeftPopupOpen(false);
            setMenuOpen(true);
        });

        // Tapping the chat while only the icon row is showing (no drawer) → back to the c.ai title bar.
        const sheld = document.getElementById('sheld');
        if (sheld) {
            sheld.addEventListener('pointerdown', () => {
                if (menuOpen && !hasOpenDrawer()) {
                    setMenuOpen(false);
                }
            }, { passive: true });
        }
    }

    function isNativeMenuOpen() {
        return ['options', 'extensionsMenu'].some((id) => {
            const el = document.getElementById(id);
            return Boolean(el && el.style.display !== 'none' && getComputedStyle(el).display !== 'none');
        });
    }

    function createMergedLeftButton() {
        const leftForm = document.getElementById('leftSendForm');
        if (!leftForm || document.getElementById('cai-left-merged-btn')) return;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'cai-left-merged-btn';
        btn.className = 'cai-left-merged-btn';
        btn.setAttribute('aria-label', 'Chat & Extension Menu');
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-expanded', 'false');
        btn.title = 'Chat Options & Extensions';
        btn.innerHTML = '<i class="fa-solid fa-plus"></i>';
        leftForm.appendChild(btn);

        btn.addEventListener('click', (e) => {
            e.preventDefault();
            // Let this click bubble: ST's own "click outside closes the menu" handlers then close
            // any native menu that is still open, so "+" never stacks on top of one.
            setLeftPopupOpen(!leftPopupOpen && !isNativeMenuOpen());
        });

        // A tap on a native trigger inside the tray: ST handles the click itself (open + Popper
        // positioning happen synchronously in that handler). Fold the tray up afterwards.
        leftForm.addEventListener('click', (e) => {
            if (!leftPopupOpen) return;
            if (e.target.closest('#options_button, #extensionsMenuButton')) {
                setTimeout(() => setLeftPopupOpen(false), 0);
            }
        });

        document.addEventListener('pointerdown', (e) => {
            if (!leftPopupOpen) return;
            if (e.target.closest('#cai-left-merged-btn, #options_button, #extensionsMenuButton')) return;
            setLeftPopupOpen(false);
        }, { passive: true });
    }

    function observeDrawers() {
        const holder = document.getElementById('top-settings-holder');
        if (!holder || drawerObserver) return;

        drawerObserver = new MutationObserver(() => {
            syncDrawerState();
        });
        drawerObserver.observe(holder, {
            subtree: true,
            attributes: true,
            attributeFilter: ['class'],
        });
    }

    function createSettingsPanel() {
        const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (!container || document.getElementById('cai_header_bar_settings')) return;

        const settings = getSettings();
        const sel = (key, value) => (settings[key] === value ? 'selected' : '');
        const block = document.createElement('div');
        block.id = 'cai_header_bar_settings';
        block.className = 'cai-header-settings';
        block.innerHTML = `
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>Cai Header Bar</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <label class="checkbox_label" for="cai_header_enabled">
                        <input id="cai_header_enabled" type="checkbox" ${settings.enabled ? 'checked' : ''} />
                        <span>Enable c.ai Character Header Bar</span>
                    </label>
                    <label class="checkbox_label" for="cai_header_show_avatar">
                        <input id="cai_header_show_avatar" type="checkbox" ${settings.showAvatar ? 'checked' : ''} />
                        <span>Show Character Avatar</span>
                    </label>
                    <label class="checkbox_label" for="cai_merge_left_buttons">
                        <input id="cai_merge_left_buttons" type="checkbox" ${settings.mergeLeftButtons ? 'checked' : ''} />
                        <span>Merge Left Input Icons into One (+)</span>
                    </label>
                    <div class="cai-setting-row">
                        <label for="cai_placeholder_mode">Input Placeholder</label>
                        <select id="cai_placeholder_mode" class="text_pole">
                            <option value="en" ${sel('placeholderMode', 'en')}>Message {{char}}...</option>
                            <option value="zh" ${sel('placeholderMode', 'zh')}>给 {{char}} 发消息</option>
                            <option value="hide" ${sel('placeholderMode', 'hide')}>Hidden (Blank)</option>
                        </select>
                    </div>
                    <div class="cai-setting-row">
                        <label for="cai_font_mode">Font (bundled, works offline)</label>
                        <select id="cai_font_mode" class="text_pole">
                            <option value="cai" ${sel('fontMode', 'cai')}>c.ai app — Open Sans</option>
                            <option value="lion" ${sel('fontMode', 'lion')}>Lion original — Fira Sans</option>
                            <option value="theme" ${sel('fontMode', 'theme')}>Use theme font</option>
                        </select>
                    </div>
                    <label class="checkbox_label" for="cai_read_aloud">
                        <input id="cai_read_aloud" type="checkbox" ${settings.readAloud ? 'checked' : ''} />
                        <span>Read-aloud button under character avatar</span>
                    </label>
                    <label class="checkbox_label" for="cai_listen_first">
                        <input id="cai_listen_first" type="checkbox" ${settings.listenFirst ? 'checked' : ''} />
                        <span>Listening mode: blur new replies until tapped</span>
                    </label>
                    <div class="cai-setting-row" data-read="listen">
                        <label for="cai_auto_voice">When a new reply is finished</label>
                        <select id="cai_auto_voice" class="text_pole">
                            <option value="off" ${sel('autoVoice', 'off')}>Wait for my tap on ▶</option>
                            <option value="prepare" ${sel('autoVoice', 'prepare')}>Get the voice ready</option>
                            <option value="play" ${sel('autoVoice', 'play')}>Get it ready and play it</option>
                        </select>
                        <small>The last two use one voice request for every reply. Only while listening mode is on.</small>
                    </div>
                    <div class="cai-setting-row">
                        <label for="cai_read_service">Read aloud through</label>
                        <select id="cai_read_service" class="text_pole">
                            <option value="aistudio" ${sel('readService', 'aistudio')}>Google AI Studio</option>
                            <option value="vertex" ${sel('readService', 'vertex')}>Vertex AI</option>
                            <option value="openrouter" ${sel('readService', 'openrouter')}>OpenRouter</option>
                        </select>
                        <small data-read="vertex">Uses the Vertex AI login and region saved in TauriTavern's API Connections, whatever the chat itself is connected to.</small>
                        <small data-read="aistudio">Uses the Google AI Studio key saved in TauriTavern's API Connections.</small>
                    </div>
                    <div class="cai-setting-row" data-read="openrouter">
                        <label for="cai_openrouter_key">OpenRouter key</label>
                        <div class="flex-container flexnowrap">
                            <input id="cai_openrouter_key" type="password" class="text_pole flex1" autocomplete="off" placeholder="sk-or-..." />
                            <div id="cai_openrouter_save" class="menu_button">Save</div>
                        </div>
                        <small>Goes straight into TauriTavern's key store (as "Custom OpenAI TTS"). This extension doesn't keep it.</small>
                    </div>
                    <div class="cai-setting-row">
                        <label for="cai_read_model">Voice model</label>
                        <select id="cai_read_model" class="text_pole">
                            <option value="3.8" ${sel('readModel', '3.8')}>Gemini 3.8 (most natural; acting notes on Vertex only)</option>
                            <option value="3.1" ${sel('readModel', '3.1')}>Gemini 3.1 (follows acting notes)</option>
                        </select>
                    </div>
                    <div class="cai-setting-row">
                        <label for="cai_gemini_voice">Voice for <b id="cai_gemini_char"></b></label>
                        <select id="cai_gemini_voice" class="text_pole"></select>
                    </div>
                    <div class="cai-setting-row" data-read="notes">
                        <label for="cai_gemini_note">Acting note for this character</label>
                        <textarea id="cai_gemini_note" class="text_pole" rows="2" placeholder="Optional. Accent or voice only, e.g. British accent"></textarea>
                    </div>
                    <div class="cai-setting-row">
                        <div id="cai_open_cleaner" class="menu_button menu_button_icon"><i class="fa-solid fa-broom"></i><span>Clean up chats (current character)</span></div>
                    </div>
                </div>
            </div>
        `;
        container.appendChild(block);

        const bind = (id, key, prop, after) => {
            block.querySelector(id).addEventListener('change', (e) => {
                getSettings()[key] = e.target[prop];
                saveSettings();
                after();
            });
        };
        bind('#cai_header_enabled', 'enabled', 'checked', applyEnabledState);
        bind('#cai_header_show_avatar', 'showAvatar', 'checked', updateHeader);
        bind('#cai_merge_left_buttons', 'mergeLeftButtons', 'checked', applyEnabledState);
        bind('#cai_placeholder_mode', 'placeholderMode', 'value', applyEnabledState);
        bind('#cai_font_mode', 'fontMode', 'value', applyEnabledState);
        bind('#cai_read_aloud', 'readAloud', 'checked', applyEnabledState);
        block.querySelector('#cai_listen_first').addEventListener('change', (e) => setListenFirst(e.target.checked));
        const refreshReader = () => {
            stopReading();
            syncReadSettings();
        };
        bind('#cai_read_service', 'readService', 'value', refreshReader);
        bind('#cai_read_model', 'readModel', 'value', refreshReader);
        bind('#cai_auto_voice', 'autoVoice', 'value', () => {});
        block.querySelector('#cai_openrouter_save').addEventListener('click', saveOpenRouterKey);
        block.querySelector('#cai_gemini_voice').addEventListener('change', (e) => saveGeminiCast({ voice: e.target.value }));
        block.querySelector('#cai_gemini_note').addEventListener('change', (e) => saveGeminiCast({ note: e.target.value.trim() }));
        syncReadSettings();
        block.querySelector('#cai_open_cleaner').addEventListener('click', () => openCleaner());
    }


    /* ---------------- Read aloud (▶ under the character avatar) ----------------
       The button is added to ST's #message_template, so every message ST renders gets one;
       messages already on screen are patched once. It speaks what is visible in the bubble.
       Requests go through TauriTavern's own routes: keys stay in TT's secret store. */

    const reader = { token: 0, mes: null, audio: null, audioUrl: '' };
    const GEMINI_MODELS = { '3.8': 'gemini-3.8-flash-tts', '3.1': 'gemini-3.1-flash-tts-preview' };
    const OPENROUTER_SPEECH_URL = 'https://openrouter.ai/api/v1/audio/speech';
    const DEFAULT_PCM_RATE = 24000;
    const GEMINI_VOICES = {
        male: {
            Achird: 'friendly', Algenib: 'gravelly', Algieba: 'smooth', Alnilam: 'firm', Charon: 'informative',
            Enceladus: 'breathy', Fenrir: 'excitable', Iapetus: 'clear', Orus: 'firm', Puck: 'upbeat',
            Rasalgethi: 'informative', Sadachbia: 'lively', Sadaltager: 'knowledgeable', Schedar: 'even',
            Umbriel: 'easy-going', Zubenelgenubi: 'casual',
        },
        female: {
            Achernar: 'soft', Aoede: 'breezy', Autonoe: 'bright', Callirrhoe: 'easy-going', Despina: 'smooth',
            Erinome: 'clear', Gacrux: 'mature', Kore: 'firm', Laomedeia: 'upbeat', Leda: 'youthful',
            Pulcherrima: 'forward', Sulafat: 'warm', Vindemiatrix: 'gentle', Zephyr: 'bright',
        },
    };
    const GEMINI_DEFAULT_VOICE = 'Algieba';
    // Starting voice and acting note per character, used until changed in the settings.
    // Keyed by hashText(avatar file name), so character names stay out of this public file.
    const CAST_PRESETS = {
        'hd79032m89m2': { voice: 'Algieba', note: 'Young upper-class British accent, unhurried drawl' },
        'y71yg91yscuzm': { voice: 'Iapetus', note: 'Young New Yorker raised in Brooklyn, relaxed and grounded, with only a faint Latino inflection' },
        'vo2p1mz45n1f': { voice: 'Charon', note: 'Gentle, low and composed, slightly distant, neutral accent' },
        '1uq6vz3udvxw4': { voice: 'Schedar', note: 'Refined upper-class British accent, low, measured and precise' },
    };
    const GEMINI_CACHE_MAX = 12;
    // 0.05 s of silence. Played inside the tap so iOS lets the same <audio> start later on.
    const SILENT_WAV = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YSADAAA' + 'A'.repeat(1067) + '==';
    const geminiCache = new Map();
    const heardClips = new WeakMap(); // message element → { blob, text } last played

    function getVisibleText(mes) {
        const body = mes.querySelector('.mes_text');
        if (!body) return '';
        // ST skips rendering off-screen messages (content-visibility), and innerText is empty
        // for those: render this one while reading it.
        mes.style.setProperty('content-visibility', 'visible', 'important');
        // innerText = only what is actually shown (skips hidden parts, keeps line breaks).
        let text = body.innerText || '';
        for (const pre of body.querySelectorAll('pre')) {
            if (pre.innerText) text = text.replace(pre.innerText, ' ');
        }
        mes.style.removeProperty('content-visibility');
        return text
            .replace(/https?:\/\/\S+/g, ' ')
            .replace(/[*_~`#|<>]+/g, ' ')
            .replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, ' ')
            .replace(/[^\S\n]+/g, ' ')
            .trim();
    }

    /** Character key of a message (or of the open chat): avatar file, else name. */
    function castKey(mes) {
        const ctx = getCtx();
        if (!ctx) return '';
        if (mes && ctx.groupId) {
            const name = mes.getAttribute('ch_name') || '';
            return ctx.characters?.find((c) => c.name === name)?.avatar || name;
        }
        const ch = ctx.characters?.[ctx.characterId];
        return ch?.avatar || ch?.name || '';
    }

    function getGeminiCast(key) {
        const settings = getSettings();
        if (!settings.castNotesReset) {
            // Before 1.12 an empty note was saved along with every voice choice.
            for (const cast of Object.values(settings.geminiCast || {})) {
                if (cast.note === '') delete cast.note;
            }
            settings.castNotesReset = true;
        }
        const cast = settings.geminiCast?.[key];
        const preset = CAST_PRESETS[hashText(key)];
        return {
            voice: cast?.voice || preset?.voice || GEMINI_DEFAULT_VOICE,
            note: cast?.note ?? preset?.note ?? '',
        };
    }

    function saveGeminiCast(patch) {
        const key = castKey();
        if (!key) return;
        const settings = getSettings();
        settings.geminiCast = { ...settings.geminiCast, [key]: { ...settings.geminiCast?.[key], ...patch } };
        saveSettings();
        stopReading();
    }

    function syncReadSettings() {
        const root = document.getElementById('cai_header_bar_settings');
        if (!root) return;
        const { readService, readModel, listenFirst } = getSettings();
        const shown = [readService, readModel, listenFirst && 'listen', (readModel === '3.1' || readService === 'vertex') && 'notes'];
        root.querySelectorAll('[data-read]').forEach((row) => {
            row.hidden = !shown.includes(row.getAttribute('data-read'));
        });
        const key = castKey();
        const cast = getGeminiCast(key);
        const select = root.querySelector('#cai_gemini_voice');
        const group = (label, mark, voices) => `<optgroup label="${label}">${Object.entries(voices)
            .map(([name, tone]) => `<option value="${name}">${mark} ${name} (${tone})</option>`).join('')}</optgroup>`;
        select.innerHTML = group('Male', '♂', GEMINI_VOICES.male) + group('Female', '♀', GEMINI_VOICES.female);
        select.value = cast.voice;
        const note = root.querySelector('#cai_gemini_note');
        note.value = cast.note;
        select.disabled = note.disabled = !key;
        root.querySelector('#cai_gemini_char').textContent = key ? resolveIdentity().name : '(open a character first)';
    }

    async function saveOpenRouterKey() {
        const input = document.getElementById('cai_openrouter_key');
        const value = input.value.trim();
        if (!value) return;
        try {
            const response = await fetch('/api/secrets/write', {
                method: 'POST',
                headers: getCtx().getRequestHeaders(),
                body: JSON.stringify({ key: 'api_key_custom_openai_tts', value, label: 'OpenRouter (read aloud)' }),
            });
            if (!response.ok) throw new Error(String(response.status));
            input.value = '';
            window.toastr?.success?.('OpenRouter key saved in TauriTavern.');
        } catch (error) {
            window.toastr?.error?.(`Could not save the key: ${error.message}`);
        }
    }

    function setReadingMes(mes, loading = false) {
        const paint = (target, on) => {
            const btn = target?.querySelector('.cai-read-btn');
            if (!btn) return;
            btn.classList.toggle('is-reading', on);
            btn.title = on ? 'Stop reading' : 'Read aloud';
            btn.setAttribute('aria-label', btn.title);
            const icon = btn.querySelector('i');
            icon.classList.toggle('fa-play', !on);
            icon.classList.toggle('fa-stop', on && !loading);
            icon.classList.toggle('fa-spinner', on && loading);
            icon.classList.toggle('fa-spin', on && loading);
        };
        paint(reader.mes, false);
        reader.mes = mes;
        paint(mes, true);
    }

    function stopAudio() {
        const audio = reader.audio;
        if (!audio) return;
        audio.onended = null;
        audio.onerror = null;
        audio.pause();
        if (reader.audioUrl) URL.revokeObjectURL(reader.audioUrl);
        reader.audioUrl = '';
    }

    function stopReading() {
        if (!reader.mes) return;
        reader.token += 1;
        setReadingMes(null);
        stopAudio();
    }

    /** Must run inside the tap: iOS then lets the same <audio> start after the request. */
    function unlockAudio() {
        reader.audio ??= new Audio();
        reader.audio.src = SILENT_WAV;
        reader.audio.play().catch(() => {});
    }

    function wavFromPcm(pcm, rate) {
        const header = new DataView(new ArrayBuffer(44));
        const ascii = (offset, text) => [...text].forEach((c, i) => header.setUint8(offset + i, c.charCodeAt(0)));
        ascii(0, 'RIFF');
        header.setUint32(4, 36 + pcm.byteLength, true);
        ascii(8, 'WAVEfmt ');
        header.setUint32(16, 16, true);
        header.setUint16(20, 1, true); // PCM
        header.setUint16(22, 1, true); // mono
        header.setUint32(24, rate, true);
        header.setUint32(28, rate * 2, true);
        header.setUint16(32, 2, true);
        header.setUint16(34, 16, true);
        ascii(36, 'data');
        header.setUint32(40, pcm.byteLength, true);
        return new Blob([header, pcm], { type: 'audio/wav' });
    }

    function describeError(status, raw) {
        let message = raw;
        try {
            const { error } = JSON.parse(raw);
            message = typeof error === 'string' ? error : error?.message || raw;
        } catch { /* plain text */ }
        if (status === 429) return 'request limit reached. Try again later, or switch service in Cai Header Bar settings.';
        if (status === 401 || /API key is required|API key not valid/i.test(message)) {
            return 'missing or invalid API key for the selected service.';
        }
        if (status === 402) return 'out of OpenRouter credits.';
        return String(message || `HTTP ${status}`).slice(0, 200);
    }

    /** Vertex: TT has no speech route for it, so this is a quiet chat request whose body is
        replaced with a speech request. TT signs it with the saved Vertex login. */
    async function fetchVertexAudio({ model, voice, text, style }) {
        const ctx = getCtx();
        const { vertexai_auth_mode, vertexai_region, vertexai_express_project_id } = ctx.chatCompletionSettings || {};
        const part = style ? { text, speech_metadata: { style } } : { text };
        const response = await fetch('/api/backends/chat-completions/generate', {
            method: 'POST',
            headers: ctx.getRequestHeaders(),
            body: JSON.stringify({
                type: 'quiet',
                stream: false,
                chat_completion_source: 'vertexai',
                vertexai_auth_mode,
                vertexai_region,
                vertexai_express_project_id,
                model,
                messages: [{ role: 'user', content: text }],
                custom_include_body: JSON.stringify({
                    contents: [{ role: 'user', parts: [part] }],
                    generationConfig: {
                        responseModalities: ['AUDIO'],
                        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
                    },
                }),
            }),
        });
        const raw = await response.text();
        if (!response.ok) throw new Error(describeError(response.status, raw));
        const result = JSON.parse(raw);
        const audio = result.responseContent?.parts?.map((p) => p.inlineData || p.inline_data).find((d) => d?.data);
        if (!audio) throw new Error(describeError(response.status, result.error ? raw : 'no audio returned.'));
        return {
            data: Uint8Array.from(atob(audio.data), (c) => c.charCodeAt(0)).buffer,
            type: audio.mimeType || audio.mime_type || '',
        };
    }

    async function fetchRouteAudio({ service, model, voice, text }) {
        const viaOpenRouter = service === 'openrouter';
        const response = await fetch(viaOpenRouter ? '/api/openai/custom/generate-voice' : '/api/google/generate-native-tts', {
            method: 'POST',
            headers: getCtx().getRequestHeaders(),
            body: JSON.stringify(viaOpenRouter
                // Gemini on OpenRouter only returns raw PCM.
                ? { provider_endpoint: OPENROUTER_SPEECH_URL, model: `google/${model}`, voice, input: text, response_format: 'pcm', speed: 1 }
                : { api: 'makersuite', model, voice, text }),
        });
        if (!response.ok) throw new Error(describeError(response.status, await response.text()));
        return { data: await response.arrayBuffer(), type: response.headers.get('content-type') || '' };
    }

    async function requestSpeech(request) {
        const { data, type } = await (request.service === 'vertex' ? fetchVertexAudio : fetchRouteAudio)(request);
        if (data.byteLength < 100) throw new Error('empty audio returned.');
        const isWav = new TextDecoder('latin1').decode(data.slice(0, 4)) === 'RIFF';
        if (isWav) return new Blob([data], { type: 'audio/wav' });
        return wavFromPcm(data, Number(/rate=(\d+)/.exec(type)?.[1]) || DEFAULT_PCM_RATE);
    }

    /* Saved clips: the last few per character, as files in TauriTavern's user/files folder, so
       they survive a restart and travel with TT's export and sync. Each character owns a fixed
       set of file names that get overwritten; nothing piles up here or in a synced copy.
       The index lives in the extension settings. Storage trouble must never block playback. */
    const CLIPS_PER_CHARACTER = 3;
    let clipWrites = Promise.resolve();

    function hashText(text) {
        let a = 0xdeadbeef;
        let b = 0x41c6ce57;
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            a = Math.imul(a ^ c, 2654435761);
            b = Math.imul(b ^ c, 1597334677);
        }
        a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
        b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
        return (b >>> 0).toString(36) + (a >>> 0).toString(36);
    }

    /** Tells whether a file still is the indexed clip (sync may bring files and settings apart). */
    function fingerprint(bytes) {
        const step = Math.max(1, Math.floor(bytes.length / 2000));
        let sample = `${bytes.length}:`;
        for (let i = 0; i < bytes.length; i += step) sample += String.fromCharCode(bytes[i]);
        return hashText(sample);
    }

    const clipFile = (owner, slot) => `cai-voice-${hashText(owner)}-${slot}.wav`;
    const getClips = (owner) => getSettings().clips?.[owner] || [];

    /** Newest first. */
    function setClips(owner, clips) {
        const settings = getSettings();
        settings.clips = { ...settings.clips, [owner]: clips };
        saveSettings();
    }

    async function loadClip(owner, key) {
        const clip = getClips(owner).find((c) => c.key === key);
        if (!clip) return null;
        const others = () => getClips(owner).filter((c) => c.key !== key);
        try {
            const response = await fetch(`/user/files/${clipFile(owner, clip.slot)}`, { cache: 'no-store' });
            const bytes = response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
            if (bytes && fingerprint(bytes) === clip.check) {
                setClips(owner, [clip, ...others()]);
                return new Blob([bytes], { type: 'audio/wav' });
            }
            setClips(owner, others());
        } catch (error) {
            console.warn('[Cai Header Bar] could not load the saved clip', error);
        }
        return null;
    }

    function toBase64(blob) {
        return new Promise((resolve, reject) => {
            const file = new FileReader();
            file.onload = () => resolve(String(file.result).split(',')[1]);
            file.onerror = () => reject(file.error);
            file.readAsDataURL(blob);
        });
    }

    async function uploadFile(name, blob) {
        const response = await fetch('/api/files/upload', {
            method: 'POST',
            headers: getCtx().getRequestHeaders(),
            body: JSON.stringify({ name, data: await toBase64(blob) }),
        });
        if (!response.ok) throw new Error(`could not save the file (${response.status})`);
    }

    async function saveClip(owner, key, blob) {
        try {
            const kept = getClips(owner).filter((c) => c.key !== key).slice(0, CLIPS_PER_CHARACTER - 1);
            const slot = Array.from({ length: CLIPS_PER_CHARACTER }, (_, i) => i + 1).find((n) => !kept.some((c) => c.slot === n));
            const check = fingerprint(new Uint8Array(await blob.arrayBuffer()));
            setClips(owner, kept); // the old clip in this slot is gone from here on
            await uploadFile(clipFile(owner, slot), blob);
            setClips(owner, [{ key, slot, check }, ...getClips(owner)]);
        } catch (error) {
            console.warn('[Cai Header Bar] could not save the clip', error);
        }
    }

    /** From memory, else the saved file, else one request (shared by taps during loading). */
    function getSpeechAudio(owner, request) {
        const { service, ...spoken } = request; // every service gives the same voice
        const key = hashText(JSON.stringify(spoken));
        const cacheKey = `${owner}|${key}`;
        let audio = geminiCache.get(cacheKey);
        geminiCache.delete(cacheKey);
        const clip = audio && getClips(owner).find((c) => c.key === key);
        if (clip) setClips(owner, [clip, ...getClips(owner).filter((c) => c !== clip)]);
        if (!audio) {
            audio = (async () => {
                await clipWrites;
                const saved = await loadClip(owner, key);
                if (saved) return saved;
                const blob = await requestSpeech(request);
                clipWrites = clipWrites.then(() => saveClip(owner, key, blob));
                return blob;
            })();
            audio.catch(() => geminiCache.delete(cacheKey));
        }
        geminiCache.set(cacheKey, audio);
        if (geminiCache.size > GEMINI_CACHE_MAX) geminiCache.delete(geminiCache.keys().next().value);
        return audio;
    }

    /** Audio for what the message shows right now; null when there is nothing to say. */
    function requestVoice(mes) {
        const text = getVisibleText(mes);
        if (!/[\p{L}\p{N}]/u.test(text)) return null;
        const { readService: service, readModel } = getSettings();
        const owner = castKey(mes);
        const { voice, note } = getGeminiCast(owner);
        // 3.8 reads its input word for word: notes go in a field of their own, which only the
        // Vertex path can send. 3.1 takes them as part of the text.
        const style = readModel !== '3.1' && service === 'vertex' && note ? { style: note } : {};
        const prompt = readModel === '3.1'
            ? `Read the transcript aloud. Style: ${note || 'natural, conversational'}.\n\n#### TRANSCRIPT\n${text}`
            : text;
        return getSpeechAudio(owner, { service, model: GEMINI_MODELS[readModel], voice, text: prompt, ...style });
    }

    async function startReading(mes) {
        const text = getVisibleText(mes);
        const voiceReady = requestVoice(mes);
        if (!voiceReady) {
            window.toastr?.info?.('Nothing to read in this message.');
            return;
        }
        stopReading();
        stopFavourite();
        unlockAudio();
        const token = reader.token;
        setReadingMes(mes, true);
        mes.querySelector('.cai-read-btn')?.classList.remove('is-ready');
        try {
            const blob = await voiceReady;
            heardClips.set(mes, { blob, text });
            if (token !== reader.token) return;
            if (!mes.isConnected) {
                stopReading();
                return;
            }
            const audio = reader.audio;
            const url = URL.createObjectURL(blob);
            reader.audioUrl = url;
            audio.src = url;
            audio.onended = () => {
                if (audio.ended && reader.audioUrl === url) stopReading();
            };
            await audio.play();
            if (token === reader.token) setReadingMes(mes);
        } catch (error) {
            if (token !== reader.token) return;
            stopReading();
            if (error.name === 'NotAllowedError') { // autoplay refused by iOS: one tap away
                mes.querySelector('.cai-read-btn')?.classList.add('is-ready');
                return;
            }
            console.error('[Cai Header Bar] read aloud failed', error);
            window.toastr?.warning?.(`Read aloud: ${error.message}`);
        }
    }

    /** Listening mode: fetch (and maybe play) the voice of a reply that has just been finished. */
    async function autoVoice(id) {
        const { enabled, readAloud, listenFirst, autoVoice: mode } = getSettings();
        if (!enabled || !readAloud || !listenFirst || mode === 'off') return;
        const ctx = getCtx();
        const mes = document.querySelector(`#chat .mes[mesid="${Number(id)}"]`);
        const message = ctx?.chat?.[Number(id)];
        if (!mes || !message || message.is_user || message.is_system || Number(id) !== ctx.chat.length - 1) return;

        const btn = mes.querySelector('.cai-read-btn');
        const swipe = message.swipe_id;
        const voiceReady = requestVoice(mes);
        if (!btn || !voiceReady) return;
        btn.classList.add('is-preparing');
        try {
            await voiceReady;
        } catch (error) {
            // A tap in the meantime reports the error itself.
            if (reader.mes !== mes) window.toastr?.warning?.(`Read aloud: ${error.message}`);
            return;
        } finally {
            btn.classList.remove('is-preparing');
        }
        if (!mes.isConnected || message.swipe_id !== swipe || reader.mes === mes) return;
        if (mode === 'play' && !reader.mes && !favs.playing && !document.hidden) startReading(mes);
        else btn.classList.add('is-ready');
    }

    function initAutoVoice() {
        const ctx = getCtx();
        const types = ctx?.eventTypes || ctx?.event_types || {};
        let stopped = false;
        ctx?.eventSource?.on?.(types.GENERATION_STARTED, () => { stopped = false; });
        ctx?.eventSource?.on?.(types.GENERATION_STOPPED, () => { stopped = true; });
        ctx?.eventSource?.on?.(types.CHARACTER_MESSAGE_RENDERED, (id, type) => {
            if (stopped || ['first_message', 'command', 'extension', 'quiet'].includes(type)) return;
            autoVoice(id); // not awaited: ST waits for its listeners
        });
        ctx?.eventSource?.on?.(types.MESSAGE_SWIPED, (id) => {
            document.querySelector(`#chat .mes[mesid="${Number(id)}"] .cai-read-btn`)?.classList.remove('is-ready');
        });
        // iOS only lets sound start by itself after one tap has played something.
        document.addEventListener('click', () => {
            const { listenFirst, autoVoice: mode } = getSettings();
            if (!reader.audio && listenFirst && mode === 'play') unlockAudio();
        });
    }

    /* ---------------- Favourite voices ----------------
       ♥ in the message toolbar keeps a clip for good, as a small MP3 in user/files (about
       0.5 MB a minute). The list itself is one JSON file next to them, so everything travels
       with TT's export and sync, and settings.json stays small. */

    const FAVOURITES_FILE = 'cai-favourites.json';
    const favs = { items: null, playing: null, token: 0, filter: '', armed: null, writes: Promise.resolve() };

    async function readFavourites() {
        const response = await fetch(`/user/files/${FAVOURITES_FILE}`, { cache: 'no-store' });
        if (response.status === 404) return (favs.items = []);
        // Anything else that goes wrong must not look like an empty list: it would be saved over.
        if (!response.ok) throw new Error(`could not read the list (${response.status})`);
        const items = JSON.parse(await response.text());
        if (!Array.isArray(items)) throw new Error('the list file is damaged');
        return (favs.items = items);
    }

    /** Applies a change to the latest list on disk, one change at a time. */
    function changeFavourites(change) {
        const write = favs.writes.then(async () => {
            const items = change(await readFavourites());
            await uploadFile(FAVOURITES_FILE, new Blob([JSON.stringify(items)], { type: 'application/json' }));
            favs.items = items;
        });
        favs.writes = write.catch(() => {});
        return write;
    }

    function parseWav(buffer) {
        const view = new DataView(buffer);
        const tag = (offset) => String.fromCharCode(...new Uint8Array(buffer, offset, 4));
        if (buffer.byteLength < 44 || tag(0) !== 'RIFF') return null;
        let rate = 0;
        for (let offset = 12; offset + 8 <= buffer.byteLength;) {
            const id = tag(offset);
            const size = view.getUint32(offset + 4, true);
            const start = offset + 8;
            if (id === 'fmt ') {
                const pcm16Mono = view.getUint16(start, true) === 1 && view.getUint16(start + 2, true) === 1 &&
                    view.getUint16(start + 14, true) === 16;
                if (!pcm16Mono) return null;
                rate = view.getUint32(start + 4, true);
            } else if (id === 'data' && rate) {
                const length = Math.min(size, buffer.byteLength - start) >> 1;
                return { rate, samples: new Int16Array(buffer.slice(start, start + length * 2)) };
            }
            offset = start + size + (size % 2);
        }
        return null;
    }

    async function toMp3(blob) {
        const wav = parseWav(await blob.arrayBuffer());
        if (!wav) return { blob, extension: 'wav', seconds: 0 };
        const { Mp3Encoder } = await import(new URL('./lib/lamejs.js', import.meta.url).href);
        const encoder = new Mp3Encoder(1, wav.rate, 64);
        const parts = [];
        const frame = 1152;
        for (let i = 0; i < wav.samples.length; i += frame) {
            parts.push(encoder.encodeBuffer(wav.samples.subarray(i, i + frame)));
            // Breathe now and then: the page stays responsive on the phone.
            if (i % (frame * 100) === 0) await new Promise((resolve) => setTimeout(resolve));
        }
        parts.push(encoder.flush());
        return {
            blob: new Blob(parts, { type: 'audio/mpeg' }),
            extension: 'mp3',
            seconds: Math.round(wav.samples.length / wav.rate),
        };
    }

    const favouriteKey = (mes) => hashText(`${castKey(mes)}|${getVisibleText(mes)}`);

    function paintHeart(mes) {
        const btn = mes.querySelector('.cai-fav-btn');
        if (!btn || !favs.items) return;
        const key = favouriteKey(mes);
        btn.classList.toggle('is-saved', favs.items.some((f) => f.key === key));
    }

    async function addFavourite(mes) {
        const btn = mes.querySelector('.cai-fav-btn');
        if (btn.classList.contains('is-saving')) return;
        const text = getVisibleText(mes);
        const owner = castKey(mes);
        const key = favouriteKey(mes);
        const name = mes.getAttribute('ch_name') || '';
        btn.classList.add('is-saving');
        try {
            if ((await readFavourites()).some((f) => f.key === key)) {
                window.toastr?.info?.('Already in Favourite voices. Remove it there.');
                return;
            }
            // Exactly what was heard, even if the voice settings have changed since.
            const heard = heardClips.get(mes);
            const clip = heard?.text === text ? heard.blob : await requestVoice(mes);
            if (!clip) {
                window.toastr?.info?.('Nothing to read in this message.');
                return;
            }
            const { blob, extension, seconds } = await toMp3(clip);
            const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
            const file = `cai-fav-${id}.${extension}`;
            await uploadFile(file, blob);
            await changeFavourites((items) => [
                { id, file, owner, name, key, text, seconds, size: blob.size, savedAt: Date.now() },
                ...items,
            ]);
            window.toastr?.success?.('Saved to Favourite voices.');
        } catch (error) {
            console.error('[Cai Header Bar] could not save the favourite', error);
            window.toastr?.warning?.(`Favourite voice: ${error.message}`);
        } finally {
            btn.classList.remove('is-saving');
            paintHeart(mes);
        }
    }

    async function getFavouriteBlob(fav) {
        const response = await fetch(`/user/files/${fav.file}`, { cache: 'no-store' });
        if (!response.ok) throw new Error(response.status === 404 ? 'the audio file is missing.' : `HTTP ${response.status}`);
        return new Blob([await response.arrayBuffer()], { type: fav.file.endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav' });
    }

    function stopFavourite() {
        if (!favs.playing) return;
        favs.playing = null;
        favs.token += 1;
        stopAudio();
        renderFavourites();
    }

    async function playFavourite(fav) {
        stopReading();
        stopFavourite();
        unlockAudio();
        const token = ++favs.token;
        favs.playing = fav.id;
        renderFavourites();
        try {
            const blob = await getFavouriteBlob(fav);
            if (token !== favs.token) return;
            const audio = reader.audio;
            const url = URL.createObjectURL(blob);
            reader.audioUrl = url;
            audio.src = url;
            audio.onended = () => {
                if (audio.ended && reader.audioUrl === url) stopFavourite();
            };
            await audio.play();
        } catch (error) {
            if (token !== favs.token) return;
            stopFavourite();
            window.toastr?.warning?.(`Favourite voice: ${error.message}`);
        }
    }

    /** Hands the file to TauriTavern's download bridge (the share sheet on iOS). */
    async function exportFavourite(fav) {
        try {
            const clean = (part) => part.replace(/[^\p{L}\p{N} -]+/gu, '').replace(/\s+/g, ' ').trim();
            const link = document.createElement('a');
            link.href = URL.createObjectURL(await getFavouriteBlob(fav));
            const opening = clean(fav.text).split(' ').slice(0, 6).join(' ').slice(0, 50);
            link.download = `${clean(fav.name) || 'Voice'} - ${opening}.${fav.file.split('.').pop()}`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        } catch (error) {
            window.toastr?.warning?.(`Favourite voice: ${error.message}`);
        }
    }

    async function removeFavourite(fav) {
        if (favs.playing === fav.id) stopFavourite();
        try {
            await changeFavourites((items) => items.filter((f) => f.id !== fav.id));
            // The list is what counts; a leftover file does no harm.
            await fetch('/api/files/delete', {
                method: 'POST',
                headers: getCtx().getRequestHeaders(),
                body: JSON.stringify({ path: `/user/files/${fav.file}` }),
            }).catch(() => {});
        } catch (error) {
            window.toastr?.warning?.(`Favourite voice: ${error.message}`);
        }
        renderFavourites();
    }

    function renderFavourites(message) {
        const root = document.getElementById('cai-favs');
        if (!root) return;
        const items = favs.items || [];
        const names = [...new Set(items.map((f) => f.name))];
        if (!names.includes(favs.filter)) favs.filter = '';
        const shown = items.filter((f) => !favs.filter || f.name === favs.filter);
        const length = (seconds) => (seconds ? ` · ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '');

        root.querySelector('.cai-fav-filters').innerHTML = names.length > 1
            ? ['', ...names].map((name) => `<button type="button" data-filter="${escapeHtml(name)}" class="${name === favs.filter ? 'is-on' : ''}">${escapeHtml(name || 'All')}</button>`).join('')
            : '';
        root.querySelector('.cai-cleaner-summary').textContent = items.length
            ? `${shown.length} · ${formatBytes(shown.reduce((sum, f) => sum + (f.size || 0), 0))}`
            : '';
        root.querySelector('.cai-cleaner-list').innerHTML = message || !shown.length
            ? `<div class="cai-cleaner-empty">${escapeHtml(message || 'Nothing here yet. Tap a message, then ♥.')}</div>`
            : shown.map((f) => `
                <div class="cai-fav-row" data-id="${escapeHtml(f.id)}">
                    <button type="button" class="cai-fav-play${favs.playing === f.id ? ' is-on' : ''}" aria-label="${favs.playing === f.id ? 'Stop' : 'Play'}"><i class="fa-solid ${favs.playing === f.id ? 'fa-stop' : 'fa-play'}"></i></button>
                    <div class="cai-cleaner-info">
                        <span class="cai-cleaner-meta"><b>${escapeHtml(f.name)}</b> · ${escapeHtml(formatDate(f.savedAt))}${length(f.seconds)}</span>
                        <span class="cai-fav-text${favs.open === f.id ? ' is-open' : ''}">${escapeHtml(f.text)}</span>
                    </div>
                    <button type="button" class="cai-fav-export" aria-label="Export"><i class="fa-solid fa-arrow-up-from-bracket"></i></button>
                    <button type="button" class="cai-fav-delete${favs.armed === f.id ? ' is-armed' : ''}" aria-label="Delete">${favs.armed === f.id ? 'Sure?' : '<i class="fa-solid fa-trash-can"></i>'}</button>
                </div>`).join('');
    }

    function ensureFavouritesDom() {
        if (document.getElementById('cai-favs')) return;
        const root = document.createElement('div');
        root.id = 'cai-favs';
        root.innerHTML = `
            <div class="cai-cleaner-sheet" role="dialog" aria-modal="true" aria-label="Favourite voices">
                <div class="cai-cleaner-head">
                    <span class="cai-cleaner-title">Favourite voices</span>
                    <button type="button" class="cai-cleaner-x" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="cai-cleaner-tools">
                    <span class="cai-fav-filters"></span>
                    <span class="cai-cleaner-summary"></span>
                </div>
                <div class="cai-cleaner-list"></div>
            </div>`;
        document.body.appendChild(root);

        root.addEventListener('click', (e) => {
            if (e.target === root || e.target.closest('.cai-cleaner-x')) {
                stopFavourite();
                document.body.classList.remove('cai-favs-open');
                return;
            }
            const filter = e.target.closest('[data-filter]');
            const fav = favs.items?.find((f) => f.id === e.target.closest('.cai-fav-row')?.dataset.id);
            const armed = favs.armed;
            favs.armed = null;
            if (filter) {
                favs.filter = filter.dataset.filter;
            } else if (fav && e.target.closest('.cai-fav-play')) {
                if (favs.playing === fav.id) stopFavourite(); else playFavourite(fav);
            } else if (fav && e.target.closest('.cai-fav-export')) {
                exportFavourite(fav);
            } else if (fav && e.target.closest('.cai-fav-delete')) {
                if (armed === fav.id) removeFavourite(fav); else favs.armed = fav.id;
            } else if (fav) {
                favs.open = favs.open === fav.id ? null : fav.id;
            }
            renderFavourites();
        });
    }

    async function openFavourites() {
        ensureFavouritesDom();
        favs.armed = null;
        document.body.classList.add('cai-favs-open');
        renderFavourites(favs.items ? '' : 'Loading…');
        try {
            await readFavourites();
            renderFavourites();
        } catch (error) {
            renderFavourites(`Favourite voices: ${error.message}`);
        }
    }

    function addFavouriteButton(mes) {
        const hint = mes.querySelector('.mes_buttons .extraMesButtonsHint');
        if (!hint || mes.querySelector('.cai-fav-btn')) return;
        const btn = document.createElement('div');
        btn.className = 'mes_button cai-fav-btn fa-solid fa-heart';
        btn.title = 'Save to Favourite voices';
        hint.before(btn);
    }

    function initFavourites() {
        document.addEventListener('click', (e) => {
            const mes = e.target.closest?.('#chat .mes');
            if (!mes) return;
            if (e.target.closest('.cai-fav-btn')) addFavourite(mes);
            else if (e.target.closest('.mes_text')) paintHeart(mes); // its toolbar is opening
        });
        readFavourites().catch((error) => console.warn('[Cai Header Bar] favourite voices', error));
    }

    function addReadButton(mes) {
        addFavouriteButton(mes);
        const avatar = mes.querySelector('.mesAvatarWrapper .avatar');
        if (!avatar || mes.querySelector('.cai-read-btn')) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cai-read-btn';
        btn.title = 'Read aloud';
        btn.setAttribute('aria-label', 'Read aloud');
        btn.innerHTML = '<i class="fa-solid fa-play"></i>';
        avatar.after(btn);
    }

    function initReadAloud() {
        document.querySelectorAll('#message_template .mes, #chat .mes').forEach(addReadButton);
        document.addEventListener('click', (e) => {
            const mes = e.target.closest?.('.cai-read-btn')?.closest('#chat .mes');
            if (!mes) return;
            if (reader.mes === mes) stopReading(); else startReading(mes);
        });

        const ctx = getCtx();
        const types = ctx?.eventTypes || ctx?.event_types || {};
        ctx?.eventSource?.on?.(types.CHAT_CHANGED, () => {
            stopReading();
            syncReadSettings();
            document.querySelectorAll('#chat .mes').forEach(addReadButton);
        });
        ctx?.eventSource?.on?.(types.MESSAGE_SWIPED, (id) => {
            if (reader.mes && Number(reader.mes.getAttribute('mesid')) === Number(id)) stopReading();
        });
    }

    /* ---------------- Listening mode ----------------
       The newest reply stays blurred until its bubble is tapped, so it can be heard before it
       is read. Only replies that arrive while the chat is open are blurred. */

    const seenSwipes = new WeakMap(); // message object → Set of swipe ids already shown
    let seenChatId = null;

    function markSeen(message) {
        if (!message) return;
        if (!seenSwipes.has(message)) seenSwipes.set(message, new Set());
        seenSwipes.get(message).add(message.swipe_id ?? 0);
    }

    function markChatSeen() {
        const ctx = getCtx();
        ctx?.chat?.forEach(markSeen);
        seenChatId = ctx?.chatId ?? null;
        updateVeil();
    }

    function updateVeil() {
        const ctx = getCtx();
        const settings = getSettings();
        const all = document.querySelectorAll('#chat .mes');
        const last = all[all.length - 1];
        const index = Number(last?.getAttribute('mesid'));
        const message = ctx?.chat?.[index];
        const veiled = settings.enabled && settings.listenFirst &&
            message && !message.is_user && index === ctx.chat.length - 1 &&
            ctx.chatId === seenChatId && // else: a chat is still being opened
            !seenSwipes.get(message)?.has(message.swipe_id ?? 0);
        document.querySelectorAll('#chat .mes.cai-veiled').forEach((mes) => {
            if (mes !== last || !veiled) mes.classList.remove('cai-veiled');
        });
        if (veiled) last.classList.add('cai-veiled');
    }

    function setListenFirst(on) {
        getSettings().listenFirst = Boolean(on);
        saveSettings();
        // What is on screen has been read already; start with the next reply.
        markChatSeen();
        const checkbox = document.getElementById('cai_listen_first');
        if (checkbox) checkbox.checked = Boolean(on);
        syncListenMenuItem();
        syncReadSettings();
    }

    function syncListenMenuItem() {
        const label = document.querySelector('#cai_listen_item span');
        if (label) label.textContent = `Listening mode: ${getSettings().listenFirst ? 'on' : 'off'}`;
    }

    function initListenFirst() {
        const chat = document.getElementById('chat');
        // Mutation callbacks run before the next paint: the text never flashes.
        if (chat) new MutationObserver(updateVeil).observe(chat, { childList: true });

        document.addEventListener('click', (e) => {
            document.querySelectorAll('.cai-just-revealed').forEach((mes) => mes.classList.remove('cai-just-revealed'));
            const mes = e.target.closest?.('.mes_text')?.closest('#chat .mes.cai-veiled');
            if (!mes) return;
            e.preventDefault();
            e.stopPropagation();
            markSeen(getCtx()?.chat?.[Number(mes.getAttribute('mesid'))]);
            mes.classList.add('cai-just-revealed');
            updateVeil();
        }, true);

        const ctx = getCtx();
        const types = ctx?.eventTypes || ctx?.event_types || {};
        ctx?.eventSource?.on?.(types.CHAT_CHANGED, markChatSeen);
        ctx?.eventSource?.on?.(types.MESSAGE_SWIPED, updateVeil);
        markChatSeen();
    }

    /* ---------------- Chat Cleaner (bulk-delete old chat files) ----------------
       ST only deletes chats one at a time. This lists the current character's chat
       files with size / message count / date and deletes the ticked ones through
       ST's own /api/chats/delete route. The currently open chat can't be selected. */

    const cleaner = { open: false, chats: [], selected: new Set(), armed: false, armTimer: 0, busy: false };

    function escapeHtml(text) {
        return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function stripJsonl(name) {
        return String(name || '').replace(/\.jsonl$/i, '');
    }

    function parseSizeToBytes(size) {
        const m = /([\d.]+)\s*([KMGT]?i?B)/i.exec(String(size || ''));
        if (!m) return 0;
        const units = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3, TB: 1024 ** 4 };
        return parseFloat(m[1]) * (units[m[2].toUpperCase().replace('I', '')] || 1);
    }

    function formatBytes(bytes) {
        if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
        if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
        if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
        return `${Math.round(bytes)} B`;
    }

    function formatDate(value) {
        const n = Number(value);
        const d = new Date(Number.isFinite(n) && n > 0 ? n : value);
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function currentCharacter() {
        const ctx = getCtx();
        if (!ctx || ctx.groupId) return null;
        const ch = ctx.characters?.[ctx.characterId];
        return ch ? { ctx, ch } : null;
    }

    async function loadCleanerChats() {
        const cur = currentCharacter();
        if (!cur) return [];
        const response = await fetch('/api/characters/chats', {
            method: 'POST',
            headers: cur.ctx.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: cur.ch.avatar }),
        });
        if (!response.ok) throw new Error(`Could not list chats (${response.status})`);
        const data = await response.json();
        const list = Array.isArray(data) ? data : Object.values(data || {});
        const openChat = stripJsonl(cur.ch.chat);
        return list
            .filter((c) => c && c.file_name)
            .map((c) => ({
                stem: stripJsonl(c.file_name),
                size: c.file_size || '',
                bytes: parseSizeToBytes(c.file_size),
                count: Number(c.chat_items ?? c.message_count ?? 0),
                last: c.last_mes,
                isOpen: stripJsonl(c.file_name) === openChat,
            }))
            .sort((a, b) => (Number(b.last) || 0) - (Number(a.last) || 0));
    }

    function disarmDelete() {
        cleaner.armed = false;
        clearTimeout(cleaner.armTimer);
    }

    function renderCleaner(message) {
        const root = document.getElementById('cai-cleaner');
        if (!root) return;
        const cur = currentCharacter();
        const list = root.querySelector('.cai-cleaner-list');
        const title = root.querySelector('.cai-cleaner-title');
        const summary = root.querySelector('.cai-cleaner-summary');
        const delBtn = root.querySelector('.cai-cleaner-delete');

        title.textContent = cur ? `Clean up chats — ${cur.ch.name}` : 'Clean up chats';

        if (message) {
            list.innerHTML = `<div class="cai-cleaner-empty">${escapeHtml(message)}</div>`;
        } else if (!cleaner.chats.length) {
            list.innerHTML = '<div class="cai-cleaner-empty">No chat files.</div>';
        } else {
            list.innerHTML = cleaner.chats.map((c, i) => `
                <label class="cai-cleaner-row${c.isOpen ? ' is-open' : ''}${cleaner.selected.has(c.stem) ? ' is-checked' : ''}">
                    <input type="checkbox" data-i="${i}" ${c.isOpen ? 'disabled' : ''} ${cleaner.selected.has(c.stem) ? 'checked' : ''} />
                    <span class="cai-cleaner-info">
                        <span class="cai-cleaner-name">${escapeHtml(c.stem)}</span>
                        <span class="cai-cleaner-meta">${c.isOpen ? '<b>open now</b> · ' : ''}${escapeHtml(formatDate(c.last))} · ${c.count} msgs · ${escapeHtml(c.size)}</span>
                    </span>
                </label>`).join('');
        }

        const picked = cleaner.chats.filter((c) => cleaner.selected.has(c.stem));
        const total = picked.reduce((sum, c) => sum + c.bytes, 0);
        summary.textContent = picked.length ? `${picked.length} selected · ${formatBytes(total)}` : `${cleaner.chats.length} chats`;
        delBtn.disabled = !picked.length || cleaner.busy;
        delBtn.classList.toggle('is-armed', cleaner.armed);
        delBtn.textContent = cleaner.busy
            ? 'Deleting…'
            : cleaner.armed
                ? `Tap again to delete ${picked.length}`
                : `Delete${picked.length ? ` ${picked.length}` : ''}`;
    }

    async function refreshCleaner() {
        disarmDelete();
        cleaner.selected.clear();
        const cur = currentCharacter();
        if (!cur) {
            cleaner.chats = [];
            renderCleaner('Open a single-character chat first (group chats aren’t supported).');
            return;
        }
        renderCleaner('Loading…');
        try {
            cleaner.chats = await loadCleanerChats();
            renderCleaner();
        } catch (error) {
            cleaner.chats = [];
            renderCleaner(error.message || String(error));
        }
    }

    async function deleteSelectedChats() {
        const cur = currentCharacter();
        if (!cur || cleaner.busy) return;
        const targets = cleaner.chats.filter((c) => cleaner.selected.has(c.stem) && !c.isOpen);
        if (!targets.length) return;

        cleaner.busy = true;
        disarmDelete();
        renderCleaner();

        let ok = 0;
        const failed = [];
        for (const c of targets) {
            try {
                const response = await fetch('/api/chats/delete', {
                    method: 'POST',
                    headers: cur.ctx.getRequestHeaders(),
                    body: JSON.stringify({ chatfile: `${c.stem}.jsonl`, avatar_url: cur.ch.avatar }),
                });
                if (!response.ok) throw new Error(String(response.status));
                ok += 1;
                try {
                    await cur.ctx.eventSource?.emit?.(cur.ctx.eventTypes?.CHAT_DELETED, c.stem);
                } catch { /* other listeners' problem */ }
            } catch {
                failed.push(c.stem);
            }
        }

        cleaner.busy = false;
        const toast = window.toastr;
        if (failed.length) {
            toast?.warning?.(`Deleted ${ok}, failed ${failed.length}`);
        } else {
            toast?.success?.(`Deleted ${ok} chat${ok === 1 ? '' : 's'}`);
        }
        await refreshCleaner();
    }

    function ensureCleanerDom() {
        if (document.getElementById('cai-cleaner')) return;
        const root = document.createElement('div');
        root.id = 'cai-cleaner';
        root.innerHTML = `
            <div class="cai-cleaner-sheet" role="dialog" aria-modal="true" aria-label="Clean up chats">
                <div class="cai-cleaner-head">
                    <span class="cai-cleaner-title">Clean up chats</span>
                    <button type="button" class="cai-cleaner-x" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
                </div>
                <div class="cai-cleaner-tools">
                    <button type="button" data-act="old">Select all except open</button>
                    <button type="button" data-act="none">Select none</button>
                    <span class="cai-cleaner-summary"></span>
                </div>
                <div class="cai-cleaner-list"></div>
                <div class="cai-cleaner-foot">
                    <span class="cai-cleaner-note">Deleted chats can't be restored on this device.</span>
                    <button type="button" class="cai-cleaner-delete" disabled>Delete</button>
                </div>
            </div>`;
        document.body.appendChild(root);

        root.addEventListener('click', (e) => {
            if (e.target === root || e.target.closest('.cai-cleaner-x')) {
                closeCleaner();
                return;
            }
            const act = e.target.closest('[data-act]')?.getAttribute('data-act');
            if (act === 'old') {
                cleaner.chats.forEach((c) => { if (!c.isOpen) cleaner.selected.add(c.stem); });
                disarmDelete();
                renderCleaner();
            } else if (act === 'none') {
                cleaner.selected.clear();
                disarmDelete();
                renderCleaner();
            } else if (e.target.closest('.cai-cleaner-delete')) {
                if (!cleaner.armed) {
                    cleaner.armed = true;
                    clearTimeout(cleaner.armTimer);
                    cleaner.armTimer = setTimeout(() => { disarmDelete(); renderCleaner(); }, 4000);
                    renderCleaner();
                } else {
                    deleteSelectedChats();
                }
            }
        });

        root.addEventListener('change', (e) => {
            const box = e.target.closest('input[type="checkbox"][data-i]');
            if (!box) return;
            const chat = cleaner.chats[Number(box.getAttribute('data-i'))];
            if (!chat || chat.isOpen) return;
            if (box.checked) cleaner.selected.add(chat.stem); else cleaner.selected.delete(chat.stem);
            disarmDelete();
            renderCleaner();
        });
    }

    function openCleaner() {
        ensureCleanerDom();
        cleaner.open = true;
        document.body.classList.add('cai-cleaner-open');
        refreshCleaner();
    }

    function closeCleaner() {
        cleaner.open = false;
        disarmDelete();
        document.body.classList.remove('cai-cleaner-open');
    }

    async function openClaudorPanel() {
        try {
            const { openClaudor } = await import(new URL('./claudor.js', import.meta.url).href);
            await openClaudor({ getCtx, getSettings, saveSettings, escapeHtml, uploadFile, hashText });
        } catch (error) {
            console.error('[Cai Header Bar] Claudor', error);
            window.toastr?.error?.(error.message, 'Claudor');
        }
    }

    function addMenuItems(attempt = 0) {
        const menu = document.getElementById('extensionsMenu');
        if (!menu) {
            if (attempt < 40) setTimeout(() => addMenuItems(attempt + 1), 500);
            return;
        }
        const add = (id, icon, label, onClick) => {
            if (document.getElementById(id)) return;
            const item = document.createElement('div');
            item.id = id;
            item.className = 'list-group-item flex-container flexGap5 interactable';
            item.tabIndex = 0;
            item.innerHTML = `<div class="fa-solid ${icon} extensionsMenuExtensionButton"></div><span>${label}</span>`;
            item.addEventListener('click', onClick);
            menu.appendChild(item);
        };
        add('cai_listen_item', 'fa-headphones', 'Listening mode', () => setListenFirst(!getSettings().listenFirst));
        add('cai_favs_item', 'fa-heart', 'Favourite voices', openFavourites);
        add('cai_claudor_item', 'fa-feather', 'Claudor', openClaudorPanel);
        add('cai_chat_cleaner_item', 'fa-broom', 'Clean up chats', () => openCleaner());
        syncListenMenuItem();
    }

    function registerQuickToggleCommand() {
        const ctx = getCtx();
        const Parser = ctx?.SlashCommandParser;
        const Cmd = ctx?.SlashCommand;
        if (!Parser?.addCommandObject || !Cmd?.fromProps) return;

        try {
            Parser.addCommandObject(Cmd.fromProps({
                name: 'cai-header',
                callback: () => {
                    const s = getSettings();
                    s.enabled = !s.enabled;
                    saveSettings();
                    applyEnabledState();
                    const checkbox = document.getElementById('cai_header_enabled');
                    if (checkbox) checkbox.checked = s.enabled;
                    return s.enabled ? 'enabled' : 'disabled';
                },
                helpString: 'Toggle Cai Header Bar on/off.',
            }));
            Parser.addCommandObject(Cmd.fromProps({
                name: 'cai-clean',
                callback: () => { openCleaner(); return ''; },
                helpString: 'Open the chat cleaner for the current character.',
            }));
        } catch {
            // Already registered
        }
    }

    function bindEvents() {
        const ctx = getCtx();
        const eventSource = ctx?.eventSource;
        const eventTypes = ctx?.eventTypes || ctx?.event_types;
        if (!eventSource || !eventTypes) return;

        const refreshEvents = [
            eventTypes.APP_READY,
            eventTypes.CHAT_CHANGED,
            eventTypes.CHARACTER_EDITED,
            eventTypes.GROUP_UPDATED,
            eventTypes.CHARACTER_DELETED,
            eventTypes.SETTINGS_UPDATED,
        ].filter(Boolean);

        for (const evt of refreshEvents) {
            eventSource.on(evt, () => {
                updateHeader();
                syncDrawerState();
                if (cleaner.open && evt === eventTypes.CHAT_CHANGED) refreshCleaner();
            });
        }
    }

    function init() {
        if (initialized) return;
        initialized = true;

        createHeaderDom();
        createMergedLeftButton();
        initReadAloud();
        initListenFirst();
        initAutoVoice();
        initFavourites();
        createSettingsPanel();
        observeDrawers();
        observePlaceholder();
        bindEvents();
        registerQuickToggleCommand();
        addMenuItems();
        applyEnabledState();

        setTimeout(updateHeader, 450);
        setTimeout(updateHeader, 1500);
    }

    if (typeof window.jQuery === 'function') {
        window.jQuery(() => init());
    } else if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
        init();
    }
})();
