// UI elements are built with text nodes. Course names, comments and file names are untrusted.
const paths = {
    home: 'M3 10 12 3l9 7v11h-6v-7H9v7H3Z',
    list: 'M9 6h12M9 12h12M9 18h12M3 6l1 1 2-3M3 12l1 1 2-3M3 18l1 1 2-3',
    calendar:
        'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M7 3v4m10-4v4M3 10h18M8 14h.4m3.6 0h.4m3.6 0h.4M8 17h.4m3.6 0h.4',
    bell: 'M5 10a7 7 0 1 1 14 0v5l2 3H3l2-3zM10 21q2 2 4 0',
    templates: 'M3 3h8v8H3zM15 3h6v8h-6zM3 15h8v6H3zM15 15h6v6h-6z',
    plus: 'M12 5v14M5 12h14',
    search: 'M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0m-2 6 6 6',
    logout: 'M10 3H4v18h6m6-14 5 5-5 5M9 12h12',
    close: 'M5 5l14 14M19 5 5 19',
    refresh: 'M21 4v6h-6M3 20v-6h6M4 9a9 9 0 0 1 17 1M20 15a9 9 0 0 1-17-1',
    book: 'M12 6Q8 3 2 4v15q6-1 10 2 4-3 10-2V4q-6-1-10 2v15',
    menu: 'M3 6h18M3 12h18M3 18h18',
    right: 'm9 5 7 7-7 7',
    archive: 'M3 4h18v5H3zM5 9v11h14V9M9 13h6',
    check: 'm4 12 5 5L20 6',
    download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
    user: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21v-2a8 5 0 0 1 16 0v2',
    send: 'm2 9 20-7-7 20-4-9zM11 13 22 2',
    copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
};

export const $ = (id) => document.getElementById(id);

export function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', paths[name]);
    svg.append(path);
    return svg;
}

export function el(type, attrs, ...children) {
    const node = document.createElement(type);
    for (const [key, value] of Object.entries(attrs ?? {})) {
        if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else if (key in node) node[key] = value;
        else node.setAttribute(key, value);
    }
    node.append(...children.flat().filter((part) => part != null && part !== false));
    return node;
}
export const box = (cls, ...parts) => el('div', { className: cls }, ...parts);
export const row = (...parts) => box('row', ...parts);
export const stack = (...parts) => box('stack', ...parts);
export const bar = (...parts) => box('bar', ...parts);
export const label = (text, ...controls) => el('label', { className: 'field' }, text, ...controls);
export const link = (text, href, cls = '') => el('a', { href, className: cls }, text);
export const badge = (text, cls = '') => el('span', { className: 'badge ' + cls }, text);
export const note = (text) => el('p', { className: 'hint' }, text);
export const title = (text) => el('h2', null, text);
export const empty = (text, type = 'book') => box('empty', icon(type), text);
export const field = (placeholder = '', attrs = {}) => el('input', { placeholder, ...attrs });
export const area = (placeholder = '', value = '', rows = 4) =>
    el('textarea', { placeholder, value: value ?? '', rows });
export const check = (text, control) => el('label', { className: 'check' }, control, text);
export const checkbox = (checked = false) => el('input', { type: 'checkbox', checked });
export function select(items, selected) {
    const control = el('select');
    for (const [value, text] of items) control.add(new Option(text, value));
    if (selected != null) control.value = selected;
    return control;
}

export function external(text, url, cls = '') {
    try {
        const u = new URL(url);
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && u.protocol === 'http:';
        if ((u.protocol === 'https:' || local) && !u.username && !u.password) {
            return el(
                'a',
                { href: u.href, target: '_blank', rel: 'noopener noreferrer', className: cls },
                text,
                ' ↗'
            );
        }
    } catch {
        /* Ignore invalid links in earlier versions of a post. */
    }
    return note('사용할 수 없는 링크입니다.');
}

const formatter = new Intl.DateTimeFormat('ko-KR', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Seoul',
});
const kst = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Seoul',
    dateStyle: 'short',
    timeStyle: 'short',
});
export const dateTime = (value) => (value ? formatter.format(new Date(value)) : '기한 없음');
export const dateInput = (value) => (value ? kst.format(new Date(value)).replace(' ', 'T') : '');
export const instant = (input) => (input.value ? new Date(input.value + '+09:00').toISOString() : undefined);
export const role = { OWNER: '개설 교사', TEACHER: '공동 교사', STUDENT: '학생', GUARDIAN: '보호자' };
export const staff = (course) => ['OWNER', 'TEACHER'].includes(course.role);
export const tone = (id) => 'tone-' + (Number(id) % 6);
export const kinds = {
    ANNOUNCEMENT: '공지',
    MATERIAL: '자료',
    ASSIGNMENT: '과제',
    QUIZ: '퀴즈',
    QUESTION: '질문',
    PRACTICE: '연습',
    EXAM: '코딩 시험',
};
export const statuses = {
    DRAFT: '작성 중',
    SUBMITTED: '제출',
    WITHDRAWN: '회수',
    RETURNED: '반환',
    MISSING: '미제출',
    SCHEDULED: '예약',
    PUBLISHED: '게시',
    GRADED: '채점 완료',
    UNPUBLISHED: '결과 비공개',
};
export function result(item) {
    return row(
        item.status &&
            badge(
                statuses[item.status] ?? item.status,
                ['SUBMITTED', 'RETURNED'].includes(item.status) ? 'good' : ''
            ),
        item.late && badge('지각', 'warm'),
        item.score != null && badge(item.score + '점', 'good')
    );
}

let messageTimer;
export function notify(message) {
    clearTimeout(messageTimer);
    $('toast').textContent = message;
    messageTimer = setTimeout(() => {
        $('toast').textContent = '';
    }, 3600);
}
export function showError(error) {
    if (error.name === 'AbortError') return;
    const errorNode = [...document.querySelectorAll('dialog[open] .error')].at(-1);
    const text = error instanceof TypeError ? '연결을 확인한 뒤 다시 시도해 주세요.' : error.message;
    if (errorNode) errorNode.textContent = text;
    else if (!$('workspace').hidden) notify(text);
}

export function button(text, action, cls = '', symbol) {
    const b = el('button', { type: 'button', className: cls }, symbol && icon(symbol), text);
    b.addEventListener('click', async () => {
        if (b.disabled) return;
        b.disabled = true;
        try {
            await action(b);
        } catch (error) {
            showError(error);
        } finally {
            b.disabled = false;
        }
    });
    return b;
}
export function glyph(name, text, action) {
    const b = button('', action, 'icon', name);
    b.title = text;
    b.setAttribute('aria-label', text);
    return b;
}

export function modal(heading, content, submit, ok = '저장') {
    const close = () => dialog.close();
    const hint = el('p', { role: 'alert', className: 'error' });
    const save = el('button', { type: 'submit', className: 'primary' }, ok);
    const form = el(
        'form',
        { method: 'post' },
        bar(title(heading), glyph('close', '창 닫기', close)),
        content,
        hint,
        submit && box('end', button('취소', close), save)
    );
    const dialog = el('dialog', { 'aria-label': heading }, form);
    dialog.addEventListener('close', () => {
        if (!dialog.hasAttribute('data-paused')) dialog.remove();
    });
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!submit || save.disabled) return;
        hint.textContent = '';
        save.disabled = true;
        try {
            if ((await submit()) !== false) close();
        } catch (error) {
            if (error.name !== 'AbortError') {
                hint.textContent = error instanceof TypeError ? '연결을 확인해 주세요.' : error.message;
                hint.scrollIntoView({ block: 'nearest' });
            }
        } finally {
            save.disabled = false;
        }
    });
    document.body.append(dialog);
    dialog.showModal();
    return dialog;
}

export function toggle(field, target, on) {
    const sync = () => {
        target.hidden = !on(field.value);
    };
    field.addEventListener('change', sync);
    sync();
}

// Search is local for a loaded roster. The caller defines exactly which attributes are searchable.
export function paged(values, render, searchable, placeholder = '이름 검색', listClass = 'stack') {
    const search = field(placeholder, { type: 'search', 'aria-label': placeholder });
    const list = box(listClass),
        pages = bar();
    const size = 30;
    let page = 0,
        matches = values;
    function paint() {
        list.replaceChildren(...matches.slice(page * size, (page + 1) * size).map(render));
        if (!matches.length) list.append(empty('표시할 항목이 없습니다.'));
        const prev = button('이전', () => {
            page--;
            paint();
        });
        const next = button('다음', () => {
            page++;
            paint();
        });
        prev.disabled = page === 0;
        next.disabled = (page + 1) * size >= matches.length;
        pages.hidden = matches.length <= size;
        pages.replaceChildren(prev, note(`${page + 1} / ${Math.ceil(matches.length / size)}`), next);
    }
    search.addEventListener('input', () => {
        const term = search.value.trim().toLowerCase();
        matches = !term ? values : values.filter((item) => searchable(item).toLowerCase().includes(term));
        page = 0;
        paint();
    });
    paint();
    return stack(searchable && values.length > 5 && search, list, pages);
}
