import { $, button, notify } from './ui.js';

const base = new URL('./', import.meta.url);
const sign = $('signin');
const submit = sign.querySelector('button[type=submit]');
let session, paused;
const accountChanged = () => new DOMException('Session changed', 'AbortError');
export const account = () => session;
const reads = new Map();

function sessionRequest(body, path = 'session') {
    return fetch(new URL(path, base), {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

function dispose(current) {
    if (!current) return;
    current.abort.abort();
    if (current.logoutKey) void sessionRequest({ logoutKey: current.logoutKey }, 'logout').catch(() => {});
}

function showLogin(expired) {
    const current = session;
    session = null;
    reads.clear();
    $('workspace').hidden = true;
    document.body.classList.remove('drawer');
    $('toast').textContent = '';
    $('login').hidden = false;
    $('sign-error').textContent = '';
    const forget = $('forget');
    if (expired) {
        paused = { userId: current.userId, teacher: current.teacher, logoutKey: current.logoutKey };
        for (const d of document.querySelectorAll('dialog[open]')) {
            d.dataset.paused = 'true';
            d.close();
        }
        current.abort.abort();
        $('sign-hint').textContent =
            '세션이 만료됐어요. 같은 계정으로 로그인하면 작성 중인 내용을 이어갈 수 있어요.';
    } else {
        dispose(current ?? (paused && { ...paused, abort: new AbortController() }));
        paused = null;
        for (const d of document.querySelectorAll('dialog')) d.remove();
        for (const id of ['main', 'nav', 'top', 'account']) $(id).replaceChildren();
        history.replaceState(null, '', base.pathname);
        sign.reset();
        $('sign-hint').textContent = '학교에서 발급한 계정으로 시작하세요.';
    }
    forget.hidden = !expired;
    sign.querySelector('fieldset').disabled = expired;
    sign.elements.password.value = '';
    sign.elements[expired ? 'password' : 'loginId'].focus();
}

export const logout = () => showLogin(false);

export function startSession(onLogin) {
    $('forget').onclick = logout;
    submit.disabled = false;
    sign.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        $('forget').disabled = true;
        $('sign-error').textContent = '';
        try {
            const body = {
                loginId: sign.elements.loginId.value.trim(),
                password: sign.elements.password.value,
                teacher: sign.elements.role.value === 'teacher',
            };
            sign.elements.password.value = '';
            const response = await sessionRequest(body);
            if (!response.ok)
                throw new Error(
                    response.status === 403
                        ? body.teacher
                            ? '이 계정에 교사 권한이 없습니다.'
                            : '클래스룸 이용 권한이 없습니다.'
                        : response.status === 401
                          ? '아이디와 비밀번호를 확인해 주세요.'
                          : '로그인할 수 없습니다. 잠시 후 다시 시도해 주세요.'
                );
            const next = await response.json();
            if (!next.token || !next.userId || next.teacher !== body.teacher)
                throw new Error('로그인 응답을 확인할 수 없습니다.');
            next.abort = new AbortController();
            if (paused && (next.userId !== paused.userId || next.teacher !== paused.teacher)) {
                dispose(next);
                throw new Error('기존 계정으로 로그인하거나, 작업을 닫고 다시 시도해 주세요.');
            }
            session = next;
            $('login').hidden = true;
            $('workspace').hidden = false;
            const continuing = Boolean(paused);
            if (paused?.logoutKey && paused.logoutKey !== next.logoutKey)
                void sessionRequest({ logoutKey: paused.logoutKey }, 'logout').catch(() => {});
            paused = null;
            if (continuing) {
                for (const d of document.querySelectorAll('dialog[data-paused]')) {
                    delete d.dataset.paused;
                    d.showModal();
                }
                notify('다시 로그인했어요. 전송하지 못한 작업은 확인 후 저장해 주세요.');
            }
            onLogin(continuing);
        } catch (error) {
            $('sign-error').textContent =
                error instanceof TypeError ? '학교 서버에 연결할 수 없습니다.' : error.message;
        } finally {
            submit.disabled = false;
            $('forget').disabled = false;
        }
    });
}

// Concurrent reads can hit the same delegation expiry. Refresh once per token and
// never replay a write on network failure or a server error.
async function refresh(active, token) {
    if (active.token !== token) return;
    if (!active.refresh) {
        active.refresh = (async () => {
            if (!active.logoutKey) return false;
            const response = await sessionRequest({ logoutKey: active.logoutKey }, 'session/refresh');
            if (!response.ok) return false;
            const next = await response.json();
            if (!next.token || next.userId !== active.userId || next.teacher !== active.teacher) return false;
            active.token = next.token;
            active.examToken = next.examToken;
            return true;
        })().finally(() => {
            delete active.refresh;
        });
    }
    const renewed = await active.refresh;
    if (session !== active) throw accountChanged();
    if (!renewed) {
        showLogin(true);
        throw accountChanged();
    }
}

export async function request(path, method = 'GET', body, blob = false) {
    const active = session;
    if (!active) throw accountChanged();
    const url = new URL(path, base);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname))
        throw new Error('잘못된 요청입니다.');
    const key = blob + url.href;
    if (method === 'GET' && reads.has(key)) return reads.get(key);
    const run = async (retry = true) => {
        const token = active.token;
        const headers = { Authorization: 'Bearer ' + token };
        if (active.teacher) headers['X-Teaching'] = 'true';
        if (active.examToken) headers['X-Exam-Token'] = active.examToken;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const response = await fetch(url, {
            method,
            headers,
            signal: active.abort.signal,
            body: body !== undefined ? JSON.stringify(body) : undefined,
            credentials: 'omit',
            redirect: 'error',
            cache: 'no-store',
        });
        if (session !== active) throw accountChanged();
        if (response.status === 401) {
            if (retry) {
                await refresh(active, token);
                return run(false);
            }
            showLogin(true);
            throw accountChanged();
        }
        if (!response.ok) {
            const detail = await response.json().catch(() => null);
            const error = new Error(
                detail?.message ||
                    {
                        403: '이 작업을 수행할 권한이 없습니다.',
                        404: '항목을 찾을 수 없습니다.',
                        409: '최근 변경사항을 확인하고 다시 시도해 주세요.',
                        413: '첨부 파일이 너무 큽니다.',
                        429: '요청이 많습니다. 잠시 후 다시 시도해 주세요.',
                    }[response.status] ||
                    '처리를 완료할 수 없습니다. 입력값을 확인해 주세요.'
            );
            error.status = response.status;
            throw error;
        }
        if (blob) {
            const data = await response.blob();
            if (session !== active) throw accountChanged();
            return data;
        }
        const text = await response.text();
        if (session !== active) throw accountChanged();
        return text ? JSON.parse(text) : null;
    };
    const promise = run();
    if (method === 'GET') reads.set(key, promise);
    else reads.clear();
    try {
        return await promise;
    } finally {
        if (reads.get(key) === promise) reads.delete(key);
    }
}

export const post = (path, body = {}) => request(path, 'POST', body);
export function download(path, name) {
    return button(
        name,
        async () => {
            const blob = await request(path, 'GET', undefined, true);
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = name.replaceAll(/[\\/]/g, '_');
            a.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
        },
        'text',
        'download'
    );
}

export function attachments(existing = []) {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    const keep = new Set(existing.map((file) => file.id));
    const saved = new WeakMap();
    const list = document.createElement('div');
    list.className = 'row';
    for (const file of existing)
        list.append(
            button(
                file.name + ' ×',
                (b) => {
                    keep.delete(file.id);
                    b.remove();
                },
                'small'
            )
        );
    async function upload() {
        const owner = account();
        const files = [...input.files];
        if (files.length + keep.size > 8 || files.some((f) => f.size > 2 * 1024 * 1024 || f.size === 0)) {
            throw new Error('첨부할 파일은 최대 8개, 파일 하나당 1바이트 이상 2MiB 이하입니다.');
        }
        const ids = [...keep];
        for (const file of files) {
            if (!saved.has(file)) {
                const data = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result.split(',')[1]);
                    reader.onerror = () => reject(new Error('파일을 열 수 없습니다.'));
                    reader.readAsDataURL(file);
                });
                if (account() !== owner) throw accountChanged();
                const response = await post('files', { name: file.name, data });
                saved.set(file, response.id);
            }
            ids.push(saved.get(file));
        }
        return ids;
    }
    return { list, input, upload };
}
