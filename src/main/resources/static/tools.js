import {
    el,
    box,
    row,
    stack,
    label,
    area,
    check,
    checkbox,
    button,
    title,
    note,
    external,
    modal,
} from './ui.js';
import { request, post } from './api.js';

const general = new Set(['DOCUMENT', 'MEETING', 'AI']);
const individual = new Set(['ORIGINALITY', 'SIS']);

function allowed(item, teacher) {
    return (
        item &&
        typeof item.key === 'string' &&
        /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(item.key) &&
        typeof item.label === 'string' &&
        item.label.trim() &&
        (general.has(item.kind) || (teacher && individual.has(item.kind)))
    );
}

// Tool responses never become HTML. Opening a link is a separate, visible user action.
function responsePanel(result) {
    const view = stack();
    if (typeof result?.text === 'string' && result.text.trim()) view.append(box('prose', result.text));
    if (typeof result?.url === 'string' && URL.canParse(result.url)) {
        const url = new URL(result.url);
        if (url.protocol === 'https:' && !url.username && !url.password) {
            view.append(external(url.host + ' 열기', url.href));
        }
    }
    if (!view.childElementCount) throw new Error('외부 도구가 사용할 수 있는 링크나 결과를 보내지 않았어요.');
    return view;
}

function openTool(endpoint, tool, source, submission) {
    const send = async (node, payload) => {
        const response = await post(endpoint + '/' + encodeURIComponent(tool.key), payload);
        if (node.closest('dialog[open], #main')) modal(tool.label, responsePanel(response));
    };

    if (tool.kind === 'AI') {
        const prompt = area('공부하다가 궁금한 점을 적어 주세요.');
        prompt.required = true;
        prompt.maxLength = 2000;
        const count = note('0 / 2,000자');
        prompt.oninput = () => {
            count.textContent = prompt.value.length.toLocaleString('ko-KR') + ' / 2,000자';
        };
        const view = stack(
            note(
                '학습 연습용 AI에 입력한 질문만 보냅니다. 이름, 학번, 연락처 등 개인정보를 입력하지 마세요.'
            ),
            label('AI 질문', prompt),
            count
        );
        modal(
            tool.label,
            view,
            async () => {
                const question = prompt.value.trim();
                if (!question || question.length > 2000)
                    throw new Error('질문은 1자 이상 2,000자 이하로 입력하세요.');
                await send(view, { prompt: question });
            },
            '질문 보내기'
        );
        return;
    }
    if (individual.has(tool.kind)) {
        const { userId, version, name, score } = submission;
        const consent = checkbox();
        consent.required = true;
        const warning =
            tool.kind === 'SIS'
                ? '이 학생의 반환된 성적(' +
                  score +
                  '점)과 만점, 수업·활동·학생 ID, 제출 버전을 외부 학사 시스템에 전송합니다.'
                : '이 학생의 제출 본문을 외부 유사도 검사 서비스에 전송합니다.';
        const view = stack(
            title((name || '학생') + ' · ' + userId + ' · 버전 ' + version),
            el('p', {}, warning),
            note('전송 대상과 학교의 외부 제공 기준을 확인하세요.'),
            check('안내된 정보의 외부 전송을 확인했습니다.', consent)
        );
        modal(
            tool.label,
            view,
            async () => {
                if (!consent.checked) throw new Error('먼저 전송할 정보를 확인하세요.');
                await send(view, { userId, version });
            },
            '확인 후 전송'
        );
        return;
    }
    return send(source, {});
}

// One lookup per activity view. The activity, current draft and grading controls work
// independently of the availability or response time of external integrations.
export function activityTools(activity, teacher, archived) {
    const endpoint = 'activities/' + activity.id + '/tools';
    const view = stack();
    let permission;
    function buttons(tools, submission) {
        return row(
            ...tools.map((tool) =>
                button(tool.label, (b) => openTool(endpoint, tool, b, submission), 'small')
            )
        );
    }
    async function load() {
        try {
            const { items } = await request(endpoint);
            const tools = items.filter((item) => allowed(item, teacher));
            const available = tools.filter((item) => general.has(item.kind));
            view.replaceChildren();
            if (available.length) view.append(box('tool-section', title('외부 도구'), buttons(available)));
            return tools;
        } catch (error) {
            if (error.name !== 'AbortError' && error.status !== 403 && error.status !== 404) {
                view.replaceChildren(
                    row(
                        note('외부 도구를 불러오지 못했어요.'),
                        button(
                            '도구 다시 불러오기',
                            () => {
                                permission = load();
                                return permission;
                            },
                            'small',
                            'refresh'
                        )
                    )
                );
            }
            return [];
        }
    }
    if (!archived && activity.kind !== 'EXAM' && activity.state === 'PUBLISHED') permission = load();
    function submissionTools(s) {
        if (!permission || !teacher || !['SUBMITTED', 'RETURNED'].includes(s.status) || !s.version)
            return null;
        const area = stack();
        permission.then((tools) => {
            const available = tools.filter(
                (t) =>
                    (t.kind === 'SIS' && s.status === 'RETURNED' && s.score != null) ||
                    (t.kind === 'ORIGINALITY' && s.body?.trim())
            );
            if (available.length)
                area.append(box('tool-section', title('제출물 도구'), buttons(available, s)));
        });
        return area;
    }
    return { view, submissionTools };
}
