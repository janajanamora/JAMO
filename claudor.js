/* Claudor: edit the current character's worldbooks and card by talking to a model over the API, without
   going through the chat. Loaded by index.js the first time the panel is opened.

   Everything is read raw and written raw: {{user}} and {{char}} reach the model as written, and
   nothing it answers passes through the chat, where TauriTavern would replace them. */

const RULES_FILE = 'cai-claudor-rules.md';
const MAX_TOKENS = 32000;
const UNDO_LIMIT = 10;
/* The card is handled like one more book, with a field per entry. */
const CARD = 'character card';
const CARD_FIELDS = ['description', 'personality', 'scenario', 'mes_example', 'system_prompt', 'post_history_instructions'];

const ROUTES = {
    openrouter: { label: 'OpenRouter', source: 'openrouter', models: ['anthropic/claude-opus-5.6', 'anthropic/claude-sonnet-5.6'] },
    claude: { label: 'Claude API', source: 'claude', models: ['claude-opus-5-6', 'claude-sonnet-5-6'] },
    vertex: { label: 'Vertex (Gemini)', source: 'vertexai', models: [] },
};
/* USD per million input / output tokens, checked 2026-12. Only for the estimate on screen. */
const PRICES = [[/opus-5[.-]6/, 4, 20], [/sonnet-5[.-]6/, 2, 10]];

const SYSTEM_PROMPT = `You maintain what a separate story model reads on every request of a SillyTavern roleplay: the worldbook entries, which are its long-term memory, and the character card. You are not writing the story and never speak as a character.

You receive the raw character card, the user persona, the worldbook entries, a stretch of the chat log and usually the preset (the general writing instructions). The person you talk to owns the story. Answer in the language they write in, casually and briefly. They read on a phone.

# How to change an entry
Put every change in one of the blocks below. They are parsed by a program and shown to the person as before/after cards; nothing is saved until they approve it.

Replace a passage:
<edit book="BOOK NAME" uid="12">
<find>text copied exactly from the entry</find>
<replace>new text</replace>
</edit>

Replace a long passage without repeating it (everything from the start of <from> to the end of <to>):
<edit book="BOOK NAME" uid="12">
<from>exact opening words</from>
<to>exact closing words</to>
<replace>new text</replace>
</edit>

Add an entry (it copies position, depth and trigger settings from the entry named in "like"; leave keys empty for a constant entry):
<add book="BOOK NAME" title="Entry title" keys="key one, key two" like="12">
text of the entry
</add>

Change the character card with the same <edit> block, using book="character card" and the field name as uid:
<edit book="character card" uid="description">
...
</edit>

Rules for the blocks:
- <find>, <from> and <to> must match the entry character for character, including indentation, and <find> and <from> must occur only once in it. To insert, find a neighbouring line and repeat it in <replace>.
- Edits to one entry are applied in the order you give them, each on the result of the previous one. Do not let them overlap.
- Write no code fences around the blocks and no escaping inside them.
- {{user}} and {{char}} are placeholders. Where an entry uses them, keep them; never swap them for the names, or names for them.
- The persona and the preset cannot be edited here. If one of those needs a change, quote the old and new text in your message for the person to paste. The preset is shared by all of the person's characters, so say so when you suggest changing it.

# When the character does not feel right
The person may ask for a different tone, or say that the story model misreads the character.
- First find the cause in the material: which line in the card, the worldbook, the example dialogue or the preset produces what they describe, or what is missing. Name it in one or two sentences.
- Then fix it there. Rewrite or cut the line at fault before adding a new one; a stack of corrections makes the character worse.
- State the logic (what pulls at the character, under which conditions), not sample actions or lines, because the story model copies examples word for word.
- Change only what the request is about. Leave the example dialogue alone unless they ask for it or it is the cause.
- If the cause could be one of two different things, ask before you rewrite.

# Facts
- The chat log is canon. If an entry contradicts it, the log wins. Never invent anything that is not in the material.
- Check who says and does each thing in the log before writing it down. Private thoughts are not events.
- The beginning of the log may already be covered by the existing summary, because the last messages of the previous round stay visible. Find where the summary stops and continue from there.
- If you cannot do something with the material given, say so instead of guessing.

# Your message
Write the blocks, and outside them a short note: what changed, and only the judgment calls that need an answer. After a memory update, also say up to which message number everything is now recorded.`;

const RULES_INTRO = `# The person's own editing conventions
Follow these for what to write and where. They were written for sessions on a computer: ignore the parts about folders, files, snapshots, drafts and delivery, and use the blocks described above instead.
If they conflict with the block format above, the block format wins. That includes the character card: here you may edit it with blocks.`;

const UPDATE_REQUEST = `Update the memory with everything new in the chat log. Follow the conventions: record the new events and the current state, compress what has aged out of the live window, fix entries that the story has made false, and keep each fact in its one home.`;

let env;
let root;
let session = null;
let busy = null; // { controller, startedAt, timer }
let books = []; // [{ name, on }]
let rules = null; // text, '' when there is none
let chatScope = 'new';
let pasting = false;
let withPreset = true;
let writes = Promise.resolve();

const $ = (selector) => root.querySelector(selector);
const settings = () => {
    const s = env.getSettings();
    s.claudor = { route: 'openrouter', models: {}, effort: 'high', ...s.claudor };
    return s.claudor;
};
const toast = (kind, message) => window.toastr?.[kind]?.(message, 'Claudor');
const sessionFile = (avatar) => `cai-claudor-${env.hashText(avatar)}.json`;
const character = () => {
    const ctx = env.getCtx();
    return ctx.groupId ? null : ctx.characters?.[ctx.characterId] || null;
};

/* ---------------- Files ---------------- */

async function readFile(name) {
    const response = await fetch(`/user/files/${name}`, { cache: 'no-store' });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`could not read ${name} (${response.status})`);
    return response.text();
}

/** The whole session is kept, so an answer that was paid for survives an app restart. */
function saveSession() {
    const { avatar } = session;
    const text = JSON.stringify(session);
    writes = writes
        .then(() => env.uploadFile(sessionFile(avatar), new Blob([text], { type: 'application/json' })))
        .catch((error) => toast('warning', `This session could not be saved: ${error.message}`));
    return writes;
}

const newSession = (char, undo = []) => ({ avatar: char.avatar, name: char.name, turns: [], undo });

async function saveRules(text) {
    await env.uploadFile(RULES_FILE, new Blob([text.trim() || '\n']));
    rules = text.trim();
}

/* ---------------- Material ---------------- */

async function findBooks(char) {
    const ctx = env.getCtx();
    const { world_info: worldInfo, selected_world_info: globalBooks } = await import('/scripts/world-info.js');
    const file = char.avatar.replace(/\.[^.]+$/, '');
    const own = [
        char.data?.extensions?.world,
        ...(worldInfo?.charLore?.find((entry) => entry.name === file)?.extraBooks || []),
        ctx.chatMetadata?.world_info,
    ];
    const shared = [ctx.powerUserSettings?.persona_description_lorebook, ...(globalBooks || [])];
    const known = new Set(ctx.getWorldInfoNames());
    const names = [...new Set([...own, ...shared])].filter((name) => name && known.has(name));
    return names.map((name) => ({ name, on: own.includes(name) }));
}

function firstNewMessage(chat) {
    for (let i = chat.length - 1; i >= 0; i--) if (chat[i].is_system) return i + 1;
    return 0;
}

function pickChat(scope) {
    const chat = env.getCtx().chat || [];
    if (scope === 'none') return { chat, from: chat.length };
    return { chat, from: scope === 'new' ? firstNewMessage(chat) : Math.max(0, chat.length - 20) };
}

const cardOwner = () => env.getCtx().characters.find((char) => char.avatar === session.avatar);

async function loadBook(name) {
    const ctx = env.getCtx();
    if (name !== CARD) return ctx.loadWorldInfo(name);
    await ctx.unshallowCharacter?.(String(ctx.characters.indexOf(cardOwner())));
    const char = cardOwner();
    return { entries: Object.fromEntries(CARD_FIELDS.map((field) => [field, { comment: `Card · ${field}`, content: char.data?.[field] ?? char[field] ?? '' }])) };
}

/** The prompts that are switched on, in the order they are sent. Slots show where the rest goes. */
function describePreset() {
    const { prompts = [], prompt_order: orders = [], preset_settings_openai: name } = env.getCtx().chatCompletionSettings || {};
    const order = (orders.find((item) => String(item.character_id) === '100001') || orders.at(-1))?.order || [];
    const parts = order.filter((item) => item.enabled).map((item) => prompts.find((prompt) => prompt.identifier === item.identifier)).filter(Boolean)
        .map((prompt) => (prompt.marker ? `<slot name="${prompt.name}"/>` : prompt.content?.trim() && `<prompt name="${prompt.name}">\n${prompt.content}\n</prompt>`)).filter(Boolean);
    return parts.some((part) => part.startsWith('<prompt')) ? { name, text: `<preset name="${name}">\n${parts.join('\n')}\n</preset>` } : null;
}

function describeEntry(entry) {
    const mode = entry.constant ? 'constant' : `triggered by: ${[...(entry.key || []), ...(entry.keysecondary || [])].join(', ')}`;
    return `<entry uid="${entry.uid}" title="${entry.comment || ''}" mode="${mode}">\n${entry.content}\n</entry>`;
}

async function buildMaterial() {
    const ctx = env.getCtx();
    const card = Object.entries((await loadBook(CARD)).entries);
    const filled = card.filter(([, { content }]) => content.trim()).map(([field, { content }]) => `<field uid="${field}">\n${content}\n</field>`);
    const parts = [
        `{{char}} is ${session.name}. {{user}} is ${ctx.name1}.`,
        `<character_card>\n${filled.join('\n')}\n</character_card>`,
        `<user_persona>\n${ctx.powerUserSettings?.persona_description || ''}\n</user_persona>`,
    ];
    for (const { name } of books.filter((book) => book.on)) {
        const book = await ctx.loadWorldInfo(name);
        const entries = Object.values(book?.entries || {}).sort((a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid));
        const off = entries.filter((entry) => entry.disable);
        parts.push([
            `<worldbook name="${name}">`,
            ...entries.filter((entry) => !entry.disable).map(describeEntry),
            ...(off.length ? [`Disabled entries, contents not shown: ${off.map((entry) => entry.comment || entry.uid).join('; ')}`] : []),
            '</worldbook>',
        ].join('\n'));
    }
    const preset = withPreset && describePreset();
    if (preset) parts.push(preset.text);
    const { chat, from } = pickChat(chatScope);
    const lines = chat.slice(from)
        .map((message, i) => ({ message, id: from + i }))
        .filter(({ message }) => !message.is_system)
        .map(({ message, id }) => `#${id} ${message.name}:\n${message.mes}`);
    if (lines.length) parts.push(`<chat_log first="${from}" last="${chat.length - 1}">\n${lines.join('\n\n')}\n</chat_log>`);
    return parts.join('\n\n');
}

function countTokens(text) {
    const wide = (text.match(/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/g) || []).length;
    return Math.round(wide + (text.length - wide) / 4);
}

const systemText = () => (rules ? `${SYSTEM_PROMPT}\n\n${RULES_INTRO}\n\n${rules}` : SYSTEM_PROMPT);

/* ---------------- Request ---------------- */

function currentModel() {
    const s = settings();
    return s.models[s.route] || ROUTES[s.route].models[0] || env.getCtx().chatCompletionSettings?.vertexai_model || '';
}

function requestBody() {
    const s = settings();
    const oai = env.getCtx().chatCompletionSettings || {};
    const messages = [{ role: 'system', content: systemText() }];
    for (const turn of session.turns) messages.push({ role: turn.role, content: turn.sent ?? turn.text });
    return {
        type: 'quiet',
        stream: true,
        chat_completion_source: ROUTES[s.route].source,
        model: currentModel(),
        messages,
        max_tokens: MAX_TOKENS,
        reasoning_effort: s.effort,
        use_sysprompt: true,
        ...(s.route === 'vertex' && {
            vertexai_auth_mode: oai.vertexai_auth_mode,
            vertexai_region: oai.vertexai_region,
            vertexai_express_project_id: oai.vertexai_express_project_id,
        }),
    };
}

/** What happened to the last proposals, for the model's next turn. */
function reportOutcome() {
    const changes = session.turns.flatMap((turn) => turn.changes || []).filter((change) => change.state !== 'open' && !change.reported);
    if (!changes.length) return '';
    const label = (change) => `${change.kind === 'add' ? 'new entry' : `uid ${change.uid}`} "${change.title}"`;
    const list = (state) => changes.filter((change) => change.state === state).map(label).join(', ');
    changes.forEach((change) => { change.reported = true; });
    return ['applied', 'skipped', 'undone'].filter(list).map((state) => `[${state}: ${list(state)}]`).join('\n');
}

async function send(text) {
    if (busy || !text.trim()) return;
    const controller = new AbortController();
    busy = { controller, startedAt: Date.now() };
    busy.timer = setInterval(renderStatus, 1000);
    const target = session;
    const turnsBefore = target.turns.length;
    const user = { role: 'user', text };
    let answer = null;
    try {
        // Cards nobody touched are settled by moving on.
        target.turns.forEach((turn) => turn.changes?.forEach((change) => { if (change.state === 'open') change.state = 'skipped'; }));
        const outcome = reportOutcome();
        user.sent = turnsBefore ? [outcome, text].filter(Boolean).join('\n\n') : `${await buildMaterial()}\n\n${text}`;
        target.turns.push(user);
        answer = { role: 'assistant', text: '' };
        render();
        const { ChatCompletionService } = env.getCtx();
        const stream = await ChatCompletionService.sendRequest(requestBody(), true, controller.signal);
        for await (const chunk of stream()) {
            if (controller.signal.aborted) break;
            answer.text = chunk.text;
            busy.length = chunk.text.length;
        }
        if (!answer.text.trim()) throw new Error(controller.signal.aborted ? 'stopped.' : 'the answer was empty.');
    } catch (error) {
        if (!answer?.text.trim()) {
            // Nothing came back: give the words back so they can simply be sent again.
            target.turns.length = turnsBefore;
            answer = null;
            $('.cai-cl-input').value = text === UPDATE_REQUEST ? '' : text;
            if (!controller.signal.aborted) toast('error', error.message);
        } else if (!controller.signal.aborted) {
            answer.cut = true;
            toast('warning', `The answer broke off: ${error.message}`);
        }
    } finally {
        clearInterval(busy.timer);
        if (controller.signal.aborted && answer) answer.cut = true;
        busy = null;
    }
    if (answer) {
        const parsed = parseAnswer(answer.text);
        answer.note = parsed.note;
        answer.changes = parsed.changes;
        answer.cut ||= parsed.cut;
        target.turns.push(answer);
        await checkChanges(target);
        saveSession();
    }
    render();
    if (answer && !document.body.classList.contains('cai-claudor-open')) toast('success', 'The answer is ready.');
}

/* ---------------- Changes ---------------- */

const BLOCK = /<(edit|add)\b([^>]*)>([\s\S]*?)<\/\1>/g;
const attribute = (text, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(text)?.[1] ?? '';
const inner = (text, tag) => {
    const match = new RegExp(`<${tag}>([\\s\\S]*)</${tag}>`).exec(text);
    return match ? match[1].replace(/^\r?\n/, '').replace(/\r?\n[ \t]*$/, '') : null;
};

function parseAnswer(text) {
    const changes = [];
    let note = text.replace(BLOCK, (_, kind, attributes, body) => {
        const book = attribute(attributes, 'book');
        if (kind === 'add') {
            changes.push({
                kind, book, state: 'open', title: attribute(attributes, 'title'), like: attribute(attributes, 'like'),
                keys: attribute(attributes, 'keys').split(/[,，]/).map((key) => key.trim()).filter(Boolean), replace: body.trim(),
            });
        } else {
            changes.push({
                kind, book, state: 'open', uid: attribute(attributes, 'uid'),
                find: inner(body, 'find'), from: inner(body, 'from'), to: inner(body, 'to'), replace: inner(body, 'replace'),
            });
        }
        return '';
    });
    // An opening tag that is still there never got its closing tag.
    const open = note.search(/<(edit|add)\s+book=/);
    const cut = open >= 0;
    if (cut) note = note.slice(0, open);
    return { changes, cut, note: note.replace(/\n{3,}/g, '\n\n').trim() };
}

/** Finds the passage an edit means. Returns { start, end } or { problem }. */
function locate(content, change) {
    const once = (needle, after = 0) => {
        const start = content.indexOf(needle, after);
        if (!needle || start < 0) return { problem: 'the quoted text is not in this entry' };
        if (content.indexOf(needle, start + 1) >= 0) return { problem: 'the quoted text occurs more than once' };
        return { start, end: start + needle.length };
    };
    if (change.replace === null) return { problem: 'the new text is missing' };
    if (!content && change.find === '') return { start: 0, end: 0 };
    if (change.find !== null) return once(change.find);
    if (change.from === null || change.to === null) return { problem: 'the quoted text is missing' };
    const first = once(change.from);
    if (first.problem) return first;
    const last = once(change.to, first.start);
    return last.problem ? last : { start: first.start, end: last.end };
}

/** Plays changes onto copies of the books. Marks each one with its before text or its problem. */
async function playChanges(changes) {
    const ctx = env.getCtx();
    const known = new Set([CARD, ...ctx.getWorldInfoNames()]);
    const copies = new Map();
    for (const change of changes) {
        change.problem = '';
        if (!known.has(change.book)) {
            change.problem = `there is no worldbook called "${change.book}"`;
            continue;
        }
        if (!copies.has(change.book)) copies.set(change.book, structuredClone(await loadBook(change.book)));
        const { entries } = copies.get(change.book);
        if (change.kind === 'add') {
            if (change.book === CARD) {
                change.problem = 'the card has no room for a new field';
                continue;
            }
            const model = entries[change.like];
            if (!model) change.problem = 'the entry to copy settings from does not exist';
            else if (!change.replace) change.problem = 'the new entry is empty';
            if (change.problem) continue;
            const all = Object.values(entries);
            const uid = Math.max(-1, ...all.map((entry) => Number(entry.uid))) + 1;
            entries[uid] = {
                ...structuredClone(model), uid, comment: change.title, content: change.replace, key: change.keys, keysecondary: [],
                constant: !change.keys.length, disable: false,
                displayIndex: Math.max(-1, ...all.map((entry) => Number(entry.displayIndex ?? entry.uid))) + 1,
            };
            change.newUid = uid;
            continue;
        }
        const entry = entries[change.uid];
        if (!entry) {
            change.problem = `there is no ${change.book === CARD ? 'card field' : 'entry'} ${change.uid}`;
            continue;
        }
        change.title = entry.comment || `uid ${change.uid}`;
        const place = locate(entry.content, change);
        if (place.problem) {
            change.problem = place.problem;
            continue;
        }
        change.before = entry.content.slice(place.start, place.end);
        entry.content = entry.content.slice(0, place.start) + change.replace + entry.content.slice(place.end);
    }
    return copies;
}

const openChanges = (target = session) => (target.turns.at(-1)?.changes || []).filter((change) => change.state === 'open');

async function checkChanges(target) {
    const changes = openChanges(target);
    await playChanges(changes);
    changes.forEach((change) => { change.on = !change.problem; });
}

async function saveCard({ entries }) {
    const ctx = env.getCtx();
    const { avatar } = session;
    const old = (await loadBook(CARD)).entries;
    const fields = Object.fromEntries(CARD_FIELDS.filter((field) => entries[field].content !== old[field].content).map((field) => [field, entries[field].content]));
    if (!Object.keys(fields).length) return;
    // Old cards keep a second copy of the first four fields outside "data".
    const outer = Object.fromEntries(Object.entries(fields).filter(([field]) => CARD_FIELDS.indexOf(field) < 4));
    const response = await fetch('/api/characters/merge-attributes', {
        method: 'POST',
        headers: ctx.getRequestHeaders(),
        body: JSON.stringify({ avatar, ...outer, data: fields }),
    });
    if (!response.ok) throw new Error(`the card could not be written (${response.status})`);
    await ctx.getOneCharacter(avatar);
    const index = ctx.characters.findIndex((char) => char.avatar === avatar);
    await ctx.eventSource.emit(ctx.eventTypes.CHARACTER_EDITED, { detail: { id: index, character: ctx.characters[index] } });
    // The card editor still holds the old text and would write it back on the next edit.
    if (String(index) === String(ctx.characterId)) {
        const { select_selected_character: refreshEditor } = await import('/script.js');
        refreshEditor(ctx.characterId, { switchMenu: false });
    }
}

async function saveBooks(copies, saved = []) {
    const ctx = env.getCtx();
    for (const [name, copy] of copies) {
        if (name === CARD) {
            await saveCard(copy);
            saved.push(name);
            continue;
        }
        try {
            await ctx.saveWorldInfo(name, copy, true);
        } catch (error) {
            // TauriTavern keeps a failed save in memory; go back to what is on disk.
            const { refreshWorldInfoAfterExternalWrite } = await import('/scripts/world-info.js');
            await refreshWorldInfoAfterExternalWrite?.(name);
            throw error;
        }
        saved.push(name);
        ctx.reloadWorldInfoEditor?.(name);
    }
}

async function applyChanges() {
    const ctx = env.getCtx();
    const chosen = openChanges().filter((change) => change.on);
    if (!chosen.length || busy) return;
    const copies = await playChanges(chosen);
    if (chosen.some((change) => change.problem)) {
        // Something else edited the entry, or a skipped edit was the ground for a later one.
        chosen.forEach((change) => { if (change.problem) change.on = false; });
        toast('warning', 'Some changes no longer fit. Nothing was saved; check the marked ones.');
        render();
        return;
    }
    const undo = { at: Date.now(), entries: [] };
    for (const [name, copy] of copies) {
        const old = (await loadBook(name)).entries;
        for (const [uid, entry] of Object.entries(copy.entries)) {
            if (old[uid]?.content !== entry.content) undo.entries.push({ book: name, uid, before: old[uid]?.content ?? null, after: entry.content });
        }
    }
    // The way back is written first.
    session.undo = [undo, ...session.undo].slice(0, UNDO_LIMIT);
    await saveSession();
    const saved = [];
    try {
        await saveBooks(copies, saved);
        openChanges().forEach((change) => { change.state = change.on ? 'applied' : 'skipped'; });
        toast('success', `Saved ${chosen.length} ${chosen.length === 1 ? 'change' : 'changes'}.`);
    } catch (error) {
        if (!saved.length) session.undo.shift();
        toast('error', `${saved.length ? `Only ${saved.join(', ')} was saved` : 'Not saved'}: ${error.message}`);
    }
    saveSession();
    render();
}

async function undoLast() {
    const ctx = env.getCtx();
    const last = session.undo[0];
    if (!last || busy) return;
    const copies = new Map();
    let kept = 0;
    for (const { book, uid, before, after } of last.entries) {
        if (!copies.has(book)) copies.set(book, structuredClone(await loadBook(book)));
        const { entries } = copies.get(book);
        // An entry that was edited again since then is left alone.
        if (entries[uid]?.content !== after) kept += 1;
        else if (before === null) delete entries[uid];
        else entries[uid].content = before;
    }
    try {
        await saveBooks(copies);
    } catch (error) {
        toast('error', `Not undone: ${error.message}`);
        return;
    }
    session.undo.shift();
    const applied = session.turns.findLast((turn) => turn.changes?.some((change) => change.state === 'applied'));
    applied?.changes.forEach((change) => {
        if (change.state === 'applied') Object.assign(change, { state: 'undone', reported: false });
    });
    saveSession();
    if (kept) toast('warning', `${kept} ${kept === 1 ? 'entry was' : 'entries were'} edited again since then and stayed as they are.`);
    else toast('success', 'The last save was undone.');
    render();
}

/* ---------------- Panel ---------------- */

const esc = (text) => env.escapeHtml(text ?? '');
const prose = (text) => esc(text).replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');

/** Dims what both versions share at the edges, so the eye lands on what changed. */
function compare(before, after) {
    const a = before.split(/(\s+)/);
    const b = after.split(/(\s+)/);
    let head = 0;
    while (head < Math.min(a.length, b.length) && a[head] === b[head]) head += 1;
    let tail = 0;
    while (tail < Math.min(a.length, b.length) - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
    const paint = (words, tag) => {
        const middle = words.slice(head, words.length - tail).join('');
        return `${esc(words.slice(0, head).join(''))}${middle ? `<${tag}>${esc(middle)}</${tag}>` : ''}${esc(words.slice(words.length - tail).join(''))}`;
    };
    return [paint(a, 'del'), paint(b, 'ins')];
}

function changeCard(change, turnIndex, index) {
    const live = change.state === 'open';
    const [before, after] = change.before === undefined ? ['', esc(change.replace)] : compare(change.before, change.replace);
    const tag = change.problem && live ? 'Does not fit' : { open: change.kind === 'add' ? 'New entry' : '', applied: 'Saved', skipped: 'Skipped', undone: 'Undone' }[change.state];
    return `
        <div class="cai-cl-change is-${change.state}${change.problem && live ? ' is-bad' : ''}" data-turn="${turnIndex}" data-change="${index}">
            <label class="cai-cl-change-head">
                ${live && !change.problem ? `<input type="checkbox" ${change.on ? 'checked' : ''}>` : ''}
                <span class="cai-cl-change-title">${esc(change.title || `uid ${change.uid}`)}</span>
                <span class="cai-cl-tag">${tag}</span>
            </label>
            ${change.problem && live ? `<div class="cai-cl-problem">${esc(change.problem)}</div>` : ''}
            ${change.keys?.length ? `<div class="cai-cl-keys">${esc(change.keys.join(', '))}</div>` : ''}
            <div class="cai-cl-diff">
                ${before ? `<div class="cai-cl-before">${before}</div>` : ''}
                <div class="cai-cl-after">${after || '<i>(removed)</i>'}</div>
            </div>
        </div>`;
}

function renderStatus() {
    const box = $('.cai-cl-status');
    if (!box) return;
    if (busy) {
        const seconds = Math.round((Date.now() - busy.startedAt) / 1000);
        box.textContent = `${busy.length ? 'Writing' : 'Reading'}… ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    }
}

function render() {
    if (!root || !session) return;
    const fresh = !session.turns.length;
    $('.cai-cleaner-title').textContent = `Claudor · ${session.name}`;
    $('[data-do="new"]').hidden = fresh || Boolean(busy);
    $('[data-do="undo"]').hidden = !session.undo.length || Boolean(busy);
    $('[data-do="send"]').innerHTML = `<i class="fa-solid ${busy ? 'fa-stop' : 'fa-arrow-up'}"></i>`;
    $('[data-do="send"]').setAttribute('aria-label', busy ? 'Stop' : 'Send');

    const list = $('.cai-cl-body');
    if (fresh && !busy) {
        renderSetup();
        return;
    }
    const lastIndex = session.turns.length - 1;
    list.innerHTML = session.turns.map((turn, i) => {
        if (turn.role === 'user') return `<div class="cai-cl-user">${esc(turn.text === UPDATE_REQUEST ? 'Update memory' : turn.text)}</div>`;
        const bad = i === lastIndex && turn.changes.some((change) => change.state === 'open' && change.problem);
        return `
            <div class="cai-cl-answer">
                ${turn.note ? `<div class="cai-cl-note">${prose(turn.note)}</div>` : ''}
                ${turn.changes.map((change, k) => changeCard(change, i, k)).join('')}
                ${turn.cut ? '<div class="cai-cl-problem">This answer was cut off. Say “continue” to get the rest.</div>' : ''}
                <div class="cai-cl-actions">
                    ${bad ? '<button type="button" data-do="fix">Ask to fix the marked ones</button>' : ''}
                    <button type="button" data-do="copy" data-turn="${i}">Copy text</button>
                </div>
            </div>`;
    }).join('') + (busy ? '<div class="cai-cl-status"></div>' : '');
    renderStatus();
    const count = openChanges().filter((change) => change.on).length;
    const apply = $('.cai-cl-apply');
    apply.hidden = Boolean(busy) || !openChanges().length;
    apply.disabled = !count;
    apply.textContent = `Save ${count} ${count === 1 ? 'change' : 'changes'}`;
    // Show the start of a new answer, or the question while waiting.
    const last = list.querySelector(busy ? '.cai-cl-status' : '.cai-cl-answer:last-of-type');
    if (last && list.dataset.shown !== `${lastIndex}${Boolean(busy)}`) last.scrollIntoView({ block: busy ? 'end' : 'start' });
    list.dataset.shown = `${lastIndex}${Boolean(busy)}`;
}

let estimateRun = 0;
async function renderEstimate() {
    const run = ++estimateRun;
    const tokens = countTokens(systemText()) + countTokens(await buildMaterial());
    if (run !== estimateRun || !$('.cai-cl-estimate')) return;
    const price = PRICES.find(([pattern]) => pattern.test(currentModel()));
    // A memory round writes roughly 8–15K tokens, thinking included.
    const cost = price ? ` · roughly $${((tokens * price[1] + 8000 * price[2]) / 1e6).toFixed(2)}–${((tokens * price[1] * 1.25 + 20000 * price[2]) / 1e6).toFixed(2)} for a memory update` : '';
    $('.cai-cl-estimate').textContent = `About ${Math.round(tokens / 1000)}K tokens to read${cost}.`;
}

function renderSetup() {
    const s = settings();
    const ctx = env.getCtx();
    const preset = describePreset();
    const { chat, from } = pickChat('new');
    const count = chat.slice(from).filter((message) => !message.is_system).length;
    const option = (value, label, chosen) => `<option value="${esc(value)}" ${value === chosen ? 'selected' : ''}>${esc(label)}</option>`;
    $('.cai-cl-apply').hidden = true;
    $('.cai-cl-body').dataset.shown = '';
    $('.cai-cl-body').innerHTML = `
        <button type="button" class="cai-cl-update" data-do="update"><b>Update memory</b><span>Record what is new in the chat</span></button>
        <div class="cai-cl-estimate">Counting…</div>
        <div class="cai-cl-form">
            <div class="cai-cl-row"><span>You are</span><b>${esc(ctx.name1)}</b></div>
            <label class="cai-cl-row"><span>Chat to read</span><select data-set="scope">
                ${option('new', `New since last hide (${count})`, chatScope)}${option('last', 'Last 20 messages', chatScope)}${option('none', 'None', chatScope)}
            </select></label>
            <div class="cai-cl-row"><span>Worldbooks</span><div class="cai-cl-books">
                ${books.map((book, i) => `<button type="button" data-book="${i}" class="${book.on ? 'is-on' : ''}">${esc(book.name)}</button>`).join('') || '<i>none linked</i>'}
            </div></div>
            ${preset ? `<div class="cai-cl-row"><span>Preset</span><div class="cai-cl-books">
                <button type="button" data-do="preset" class="${withPreset ? 'is-on' : ''}">${esc(preset.name)}</button>
            </div></div>` : ''}
            <div class="cai-cl-row"><span>Conventions</span><div class="cai-cl-books">
                <button type="button" data-do="rules">${rules ? `Loaded · ${rules.length.toLocaleString('en')} characters` : 'Choose file…'}</button>
                <button type="button" data-do="rules-paste">Paste…</button>
                ${rules ? '<button type="button" data-do="rules-off">Remove</button>' : ''}
            </div></div>
            ${pasting ? `<div class="cai-cl-paste">
                <textarea placeholder="Paste the conventions here"></textarea>
                <div class="cai-cl-actions"><button type="button" data-do="rules-save">Save</button><button type="button" data-do="rules-paste">Cancel</button></div>
            </div>` : ''}
            <label class="cai-cl-row"><span>Send through</span><select data-set="route">
                ${Object.entries(ROUTES).map(([id, route]) => option(id, route.label, s.route)).join('')}
            </select></label>
            <label class="cai-cl-row"><span>Model</span><input type="text" data-set="model" list="cai-cl-models" value="${esc(currentModel())}" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
            <datalist id="cai-cl-models">${ROUTES[s.route].models.map((model) => `<option value="${model}">`).join('')}</datalist>
            <label class="cai-cl-row"><span>Thinking</span><select data-set="effort">
                ${['low', 'medium', 'high'].map((effort) => option(effort, effort[0].toUpperCase() + effort.slice(1), s.effort)).join('')}
            </select></label>
        </div>`;
    renderEstimate().catch((error) => { if ($('.cai-cl-estimate')) $('.cai-cl-estimate').textContent = error.message; });
}

function buildDom() {
    root = document.createElement('div');
    root.id = 'cai-claudor';
    root.innerHTML = `
        <div class="cai-cleaner-sheet" role="dialog" aria-modal="true" aria-label="Claudor">
            <div class="cai-cleaner-head">
                <span class="cai-cleaner-title"></span>
                <span class="cai-cl-tools">
                    <button type="button" data-do="undo">Undo save</button>
                    <button type="button" data-do="new">New</button>
                    <button type="button" class="cai-cleaner-x" data-do="close" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
                </span>
            </div>
            <div class="cai-cl-body"></div>
            <button type="button" class="cai-cl-apply" data-do="apply" hidden></button>
            <div class="cai-cl-bar">
                <textarea class="cai-cl-input" rows="1" placeholder="What should change?"></textarea>
                <button type="button" class="cai-cl-send" data-do="send"></button>
            </div>
            <input type="file" accept=".md,.txt,text/plain,text/markdown" hidden>
        </div>`;
    document.body.appendChild(root);

    let armed = null;
    const actions = {
        close: () => document.body.classList.remove('cai-claudor-open'),
        update: () => send(UPDATE_REQUEST),
        send: () => {
            if (busy) return busy.controller.abort();
            const input = $('.cai-cl-input');
            const text = input.value;
            if (!text.trim()) return undefined;
            input.value = '';
            input.style.height = '';
            input.blur();
            return send(text.trim());
        },
        apply: applyChanges,
        undo: undoLast,
        new: () => {
            session = newSession(session, session.undo);
            saveSession();
            render();
        },
        fix: () => send(`These changes could not be placed. Copy the current text exactly and send only these again:\n${openChanges()
            .filter((change) => change.problem).map((change) => `- ${change.title || `uid ${change.uid}`}: ${change.problem}`).join('\n')}`),
        rules: () => root.querySelector('input[type="file"]').click(),
        preset: () => {
            withPreset = !withPreset;
            render();
        },
        'rules-paste': () => {
            pasting = !pasting;
            render();
        },
        'rules-save': async () => {
            const { value } = $('.cai-cl-paste textarea');
            if (value.trim()) await saveRules(value);
            pasting = false;
            render();
        },
        'rules-off': async () => {
            await saveRules('');
            render();
        },
    };
    root.addEventListener('click', async (e) => {
        if (e.target === root) return actions.close();
        const book = e.target.closest('[data-book]');
        if (book) {
            books[book.dataset.book].on = !books[book.dataset.book].on;
            return render();
        }
        const button = e.target.closest('[data-do]');
        if (!button) {
            e.target.closest('.cai-cl-diff')?.classList.toggle('is-open');
            return undefined;
        }
        const name = button.dataset.do;
        if (name === 'copy') {
            const { note, text } = session.turns[button.dataset.turn];
            return navigator.clipboard.writeText(note || text).then(() => toast('success', 'Copied.'), () => toast('warning', 'Could not copy.'));
        }
        // Undo and New take a second tap.
        if ((name === 'undo' || name === 'new') && armed !== button) {
            const label = button.textContent;
            armed = button;
            button.textContent = 'Sure?';
            setTimeout(() => {
                if (armed === button) armed = null;
                button.textContent = label;
            }, 2500);
            return undefined;
        }
        armed = null;
        try {
            await actions[name]();
        } catch (error) {
            console.error('[Cai Header Bar] Claudor', error);
            toast('error', error.message);
        }
        return undefined;
    });
    root.addEventListener('change', async (e) => {
        const s = settings();
        const card = e.target.closest('.cai-cl-change');
        const { set } = e.target.dataset;
        if (card) session.turns[card.dataset.turn].changes[card.dataset.change].on = e.target.checked;
        else if (set === 'scope') chatScope = e.target.value;
        else if (set === 'route') s.route = e.target.value;
        else if (set === 'model') s.models[s.route] = e.target.value.trim();
        else if (set === 'effort') s.effort = e.target.value;
        else if (e.target.type === 'file') {
            const [file] = e.target.files;
            if (!file) return;
            try {
                await saveRules(await file.text());
            } catch (error) {
                toast('error', error.message);
            }
            e.target.value = '';
        } else return;
        env.saveSettings();
        render();
    });
    $('.cai-cl-input').addEventListener('input', (e) => {
        e.target.style.height = 'auto';
        e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
    });
    // Keep the box above the iOS keyboard.
    const fit = () => {
        const view = window.visualViewport;
        root.style.setProperty('--cai-cl-height', `${view.height}px`);
        root.style.setProperty('--cai-cl-top', `${view.offsetTop}px`);
    };
    window.visualViewport?.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('scroll', fit);
    if (window.visualViewport) fit();
}

export async function openClaudor(environment) {
    env = environment;
    if (!root) buildDom();
    const char = character();
    if (!busy && !char) {
        toast('info', env.getCtx().groupId ? 'Group chats are not supported.' : 'Open a character first.');
        return;
    }
    if (!busy) {
        rules ??= ((await readFile(RULES_FILE)) || '').trim();
        books = await findBooks(char);
        if (session?.avatar !== char.avatar) {
            const saved = await readFile(sessionFile(char.avatar));
            session = saved ? JSON.parse(saved) : newSession(char);
            chatScope = 'new';
        }
    }
    document.body.classList.add('cai-claudor-open');
    $('.cai-cl-body').dataset.shown = '';
    render();
}
