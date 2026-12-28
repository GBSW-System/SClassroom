import {
    el,
    box,
    row,
    bar,
    stack,
    title,
    label,
    field,
    area,
    button,
    glyph,
    note,
    link,
    modal,
    empty,
    badge,
    result,
    dateTime,
    instant,
    external,
    notify,
    paged,
    check,
    checkbox,
    select,
    kinds,
    statuses,
    staff,
} from './ui.js';
import { account, request, post, download, attachments } from './api.js';
import { picker } from './courses.js';
import { activityTools } from './tools.js';

const own = (a) => a.authorId === account().userId;
const url = (a) => 'activities/' + a.id;
const route = (a) => '#course/' + a.courseId + '/activity/' + a.id;
const scored = (kind) => ['ASSIGNMENT', 'QUIZ', 'PRACTICE', 'QUESTION', 'EXAM'].includes(kind);
const name = (item) => (item.name || '학생') + ' · ' + item.userId;
const number = (value, max = 100000) => field('', { type: 'number', min: 0, max, value, step: '0.01' });
const optional = (items, prompt) => select([['', prompt], ...items.map((o) => [o.id, o.name])]);
const files = (items) => row((items ?? []).map((file) => download('files/' + file.id, file.name)));
const folder = (text, ...parts) => el('details', {}, el('summary', {}, text), stack(...parts));
const addFiles = (input) =>
    stack(label('파일 첨부', input.input), note('파일당 최대 2MiB · 최대 8개'), input.list);
const panel = (...parts) => box('panel', stack(...parts));

function coursesPicker(ctx, current = false) {
    const choices = ctx.courses.filter((c) => staff(c) && !c.archived && (current || c.id !== ctx.course.id));
    if (!choices.length) return { ids: () => [], view: null };
    return picker(
        choices,
        (c) => c.title,
        (c) => c.id,
        '개'
    );
}

function questionsEditor() {
    const rows = stack();
    const data = new Map();
    function add() {
        const prompt = area('문제를 입력하세요.', '', 2);
        const choices = area('선택지를 한 줄에 하나씩 입력하세요.', '', 3);
        const answer = field('', { type: 'number', min: 1, value: 1 });
        const block = panel(
            label('문제', prompt),
            label('선택지', choices),
            bar(
                label('정답 번호 (1번부터)', answer),
                button(
                    '문제 삭제',
                    () => {
                        block.remove();
                        data.delete(block);
                    },
                    'danger small'
                )
            )
        );
        rows.append(block);
        data.set(block, () => {
            const options = choices.value
                .split('\n')
                .map((t) => t.trim())
                .filter(Boolean);
            const index = Number(answer.value) - 1;
            if (!prompt.value.trim() || options.length < 2 || index < 0 || index >= options.length) {
                throw new Error('문제와 선택지 2개 이상, 올바른 정답 번호를 입력하세요.');
            }
            return { prompt: prompt.value.trim(), choices: options, answer: index };
        });
    }
    add();
    return {
        view: stack(bar(title('객관식 문제'), button('문제 추가', add, 'small', 'plus')), rows),
        value() {
            if (!data.size) throw new Error('문제를 한 개 이상 추가하세요.');
            return [...data.values()].map((read) => read());
        },
    };
}

function rubricEditor() {
    const rows = stack();
    function add() {
        const text = field('예) 논리성', { 'aria-label': '평가 기준' });
        const points = number(10);
        points.setAttribute('aria-label', '배점');
        const block = row(
            text,
            points,
            '점',
            glyph('close', '기준 삭제', () => block.remove())
        );
        rows.append(block);
    }
    return {
        view: stack(bar(title('평가 기준'), button('기준 추가', add, 'small', 'plus')), rows),
        value(total) {
            const entries = [...rows.children].map((block) => {
                const [text, points] = block.querySelectorAll('input');
                if (!text.value.trim() || Number(points.value) <= 0)
                    throw new Error('각 기준의 이름과 배점을 확인하세요.');
                return { label: text.value.trim(), points: Number(points.value) };
            });
            const sum = entries.reduce((n, c) => n + c.points, 0);
            if (entries.length && Math.abs(sum - total) > 0.001)
                throw new Error('평가 기준의 합과 총점을 맞춰 주세요.');
            return entries;
        },
    };
}

function editor(ctx, initial) {
    const c = ctx.course;
    const teacher = staff(c);
    const kind = select(teacher ? Object.entries(kinds) : [['ANNOUNCEMENT', '글']], initial);
    const heading = field('제목을 입력하세요.', { required: true });
    const body = area('내용을 입력하세요.');
    const topic = optional(c.topics ?? [], '주제 없음');
    const period = optional(c.periods ?? [], '평가 기간 없음');
    const category = Object.keys(c.weights ?? {}).length
        ? select([['', '분류 선택'], ...Object.keys(c.weights).map((k) => [k, k])])
        : field('예) 수행평가');
    const points = number(100);
    const due = field('', { type: 'datetime-local' });
    const publish = field('', { type: 'datetime-local' });
    const draft = checkbox(),
        copy = checkbox();
    const attach = attachments();
    const links = area('https:// 로 시작하는 주소를 한 줄에 하나씩 입력하세요.', '', 2);
    const questions = questionsEditor(),
        rubric = rubricEditor();
    const exam = field('SOJ 시험 ID', { type: 'number', min: 1 });
    const examBox = stack(
        label('SOJ 시험 번호', exam),
        note('시험 기간과 배점은 SOJ에서 가져옵니다. SOJ에서 확정한 명단과 동일하게 배정해 주세요.')
    );
    const recipients = select([
        ['all', '수업 전체'],
        ['users', '학생 지정'],
        ['groups', '소그룹 지정'],
    ]);
    const students = picker(
        (c.members ?? []).filter((m) => m.role === 'STUDENT'),
        name,
        (m) => m.userId
    );
    const groups = picker(
        c.groups ?? [],
        (g) => g.name,
        (g) => g.id,
        '개'
    );
    const also = coursesPicker(ctx);
    const total = label('총점', points);
    const deadline = label('마감 시각 (한국 시간)', due);
    const schedule = label('예약 게시 (한국 시간)', publish);
    const multi =
        also.view &&
        folder('다른 수업에도 게시', note('현재 수업과 함께 게시할 수업을 선택하세요.'), also.view);
    const scoreBox = stack(
        row(total, label('성적 분류', category), label('평가 기간', period)),
        deadline,
        rubric.view
    );
    function show(target, visible) {
        target.hidden = !visible;
        for (const control of target.querySelectorAll('input, textarea, select')) control.disabled = !visible;
    }
    function sync() {
        const k = kind.value;
        show(scoreBox, scored(k));
        show(rubric.view, ['ASSIGNMENT', 'QUESTION'].includes(k));
        show(examBox, k === 'EXAM');
        show(questions.view, ['QUIZ', 'PRACTICE'].includes(k));
        students.view.hidden = recipients.value !== 'users';
        groups.view.hidden = recipients.value !== 'groups';
        const exam = k === 'EXAM';
        const standard = !exam && scored(k);
        show(deadline, standard);
        show(total, standard);
        show(schedule, !exam && !draft.checked);
        if (multi) multi.hidden = exam || recipients.value !== 'all';
    }
    kind.onchange = recipients.onchange = draft.onchange = sync;
    sync();
    const audience = stack(label('배포 대상', recipients), students.view, groups.view, multi);
    const view = stack(
        teacher && row(label('유형', kind), label('주제', topic)),
        label('제목', heading),
        label('내용', body),
        teacher && examBox,
        teacher && questions.view,
        teacher && scoreBox,
        folder(
            '첨부 파일 및 링크',
            addFiles(attach),
            label('참고 링크', links),
            teacher && check('학생별로 파일 사본 제공', copy)
        ),
        teacher && audience,
        teacher && schedule,
        teacher && check('게시하지 않고 초안으로 저장', draft)
    );
    modal(
        teacher ? '수업 활동 만들기' : '스트림 글쓰기',
        view,
        async () => {
            const k = kind.value;
            const payload = {
                kind: k,
                title: heading.value.trim(),
                body: body.value.trim(),
                links: links.value
                    .split('\n')
                    .map((v) => v.trim())
                    .filter(Boolean),
            };
            for (const item of payload.links) {
                const address = URL.canParse(item) ? new URL(item) : null;
                if (!address || address.protocol !== 'https:' || address.username || address.password)
                    throw new Error('참고 링크에 올바른 HTTPS 주소를 입력해 주세요.');
            }
            if (teacher) {
                const userIds = recipients.value === 'users' ? students.ids() : [];
                const groupIds = recipients.value === 'groups' ? groups.ids() : [];
                if (recipients.value !== 'all' && !userIds.length && !groupIds.length)
                    throw new Error('배포 대상을 선택하세요.');
                Object.assign(payload, {
                    userIds,
                    groupIds,
                    courseIds: multi && !multi.hidden ? also.ids() : [],
                    perStudentCopy: copy.checked,
                    topicId: Number(topic.value) || undefined,
                    publishAt: schedule.hidden ? undefined : instant(publish),
                    draft: draft.checked,
                });
                if (scored(k))
                    Object.assign(payload, {
                        category: category.value.trim() || undefined,
                        periodId: Number(period.value) || undefined,
                        points: total.hidden ? undefined : Number(points.value),
                        dueAt: deadline.hidden ? undefined : instant(due),
                    });
                if (!rubric.view.hidden) payload.rubric = rubric.value(payload.points);
                if (!questions.view.hidden) payload.questions = questions.value();
                if (k === 'EXAM') {
                    if (!account().examToken) throw new Error('SOJ 연동 설정과 교사 권한을 확인하세요.');
                    payload.examId = Number(exam.value);
                    if (!Number.isSafeInteger(payload.examId) || payload.examId <= 0)
                        throw new Error('SOJ 시험 번호를 입력하세요.');
                }
            }
            payload.fileIds = await attach.upload();
            if (!view.closest('dialog[open]')) return;
            await post('courses/' + c.id + '/activities', payload);
            notify(
                payload.draft
                    ? '초안을 저장했어요.'
                    : payload.publishAt
                      ? '게시를 예약했어요.'
                      : '게시했어요.'
            );
            await ctx.reload();
        },
        '저장'
    );
}

export async function activityList(ctx, page) {
    const course = ctx.course;
    const { items } = await request('courses/' + course.id + '/activities');
    const teacher = staff(course);
    const feed = page !== 'activities';
    const topic = optional(course.topics ?? [], '모든 주제');
    const type = select([['', '모든 유형'], ...Object.entries(kinds)]);
    const list = stack();
    const names = new Map((course.topics ?? []).map((t) => [t.id, t.name]));
    function item(a) {
        const summary = row(
            badge(kinds[a.kind]),
            a.state !== 'PUBLISHED' && badge(statuses[a.state], 'warm'),
            names.has(a.topicId) && badge(names.get(a.topicId)),
            a.publishAt && note(dateTime(a.publishAt))
        );
        return el(
            'a',
            { className: 'panel activity', href: route(a) },
            stack(
                summary,
                title(a.title),
                feed && a.body && box('excerpt', a.body),
                bar(
                    row(a.dueAt && note('마감 ' + dateTime(a.dueAt)), result(a)),
                    el('span', { className: 'open' }, '열기 →')
                )
            )
        );
    }
    function render() {
        const matches = items.filter(
            (a) =>
                (!topic.value || a.topicId === Number(topic.value)) && (!type.value || type.value === a.kind)
        );
        list.replaceChildren(
            matches.length
                ? paged(matches, item, (a) => a.title + ' ' + (a.body || ''), '활동 검색')
                : empty(feed ? '아직 올라온 소식이 없습니다.' : '해당하는 수업 활동이 없습니다.')
        );
    }
    topic.onchange = type.onchange = render;
    render();
    const canWrite = !course.archived && (teacher || course.posting === 'ALL');
    return stack(
        bar(
            title(feed ? '수업 소식' : '수업 활동'),
            canWrite &&
                button(
                    feed ? '글 쓰기' : '활동 만들기',
                    () => editor(ctx, feed || !teacher ? 'ANNOUNCEMENT' : 'ASSIGNMENT'),
                    'primary',
                    'plus'
                )
        ),
        !feed && row(label('주제', topic), label('유형', type)),
        list
    );
}

function reuse(ctx, a) {
    const other = coursesPicker(ctx, true);
    const text = field('', { value: a.title, required: true });
    modal(
        '활동 재사용',
        stack(label('새 제목', text), title('수업 선택'), other.view),
        async () => {
            if (!other.ids().length) throw new Error('활동을 추가할 수업을 선택하세요.');
            await post(url(a) + '/reuse', { courseIds: other.ids(), title: text.value.trim() });
            notify('선택한 수업에 활동을 추가했어요.');
            await ctx.reload();
        },
        '재사용'
    );
}

function comments(ctx, a) {
    const text = area('댓글을 입력하세요.', '', 2);
    const entries = a.comments ?? [];
    const names = new Map((ctx.course.members ?? []).map((m) => [m.userId, m.name]));
    const send = button(
        '댓글 등록',
        async () => {
            const body = text.value.trim();
            if (!body) throw new Error('댓글을 입력하세요.');
            await post(url(a) + '/comments', { body });
            text.value = '';
            // Adding a comment must not destroy an unsaved submission or marking form.
            const latest = await request(url(a));
            list.replaceChildren(render(latest.comments ?? []));
        },
        'primary',
        'send'
    );
    function render(items) {
        return stack(
            title('댓글 ' + items.length),
            items.length > 0 &&
                paged(items, (c) =>
                    box(
                        'line',
                        bar(
                            el('strong', null, names.get(c.userId) || '사용자 ' + c.userId),
                            note(dateTime(c.createdAt))
                        ),
                        box('prose', c.body)
                    )
                )
        );
    }
    const list = stack(render(entries));
    return panel(
        list,
        !ctx.course.archived &&
            (staff(ctx.course) || ctx.course.posting === 'ALL') &&
            stack(label('댓글 작성', text), box('end', send))
    );
}

function answers(a, s) {
    if (!a.questions?.length) return null;
    return stack(
        ...a.questions.map((q, i) => {
            const choice = s.answers?.[i];
            return box(
                'line',
                title(i + 1 + '. ' + q.prompt),
                note('선택 · ' + (q.choices[choice] ?? '응답 없음'))
            );
        })
    );
}

function evidence(a, s) {
    return stack(
        bar(
            row(s.version != null && badge('버전 ' + s.version), result(s)),
            s.submittedAt && note(dateTime(s.submittedAt))
        ),
        s.attempts != null && note('응시 횟수 ' + s.attempts + '회'),
        s.adjustedEndsAt && note('개인 마감 ' + dateTime(s.adjustedEndsAt)),
        s.body && box('prose', s.body),
        answers(a, s),
        files(s.files),
        (a.rubric ?? []).map((r, i) => bar(r.label, note((s.marks?.[i] ?? '–') + ' / ' + r.points + '점'))),
        s.feedback && box('feedback', title('교사 피드백'), box('prose', s.feedback))
    );
}

function historyButton(a, userId) {
    return button(
        '제출 이력',
        async () => {
            const { items } = await request(url(a) + '/history?userId=' + userId);
            modal(
                '제출 이력',
                paged(items, (s) => panel(evidence(a, s)))
            );
        },
        'small',
        'clock'
    );
}

function studentWork(ctx, a) {
    const userId = account().userId;
    const s = (a.submissions ?? []).find((sub) => sub.userId === userId);
    const current = s ?? { status: a.status || 'MISSING' };
    if (a.kind === 'EXAM' && !s) return note('현재 공개된 시험 결과가 없습니다.');
    const history = a.kind !== 'EXAM' && s && historyButton(a, userId);
    const summary = stack(bar(title('내 제출물'), history), evidence(a, current));
    if (ctx.course.archived || a.kind === 'EXAM') return summary;
    const submit = (data) => post(url(a) + '/submit', data);
    if (current.status === 'SUBMITTED') {
        summary.append(
            box(
                'end',
                button('제출 회수', () => {
                    modal(
                        '제출 회수',
                        note(
                            '회수하면 다시 제출하기 전까지 미제출 상태입니다. 다시 제출할 때 마감 시각을 넘기면 지각으로 표시될 수 있습니다.'
                        ),
                        async () => {
                            await submit({ action: 'WITHDRAW', version: current.version });
                            await ctx.reload();
                        },
                        '회수'
                    );
                })
            )
        );
        return summary;
    }
    const body = area('답변을 입력하거나 파일을 첨부하세요.', current.body);
    const upload = attachments(current.files);
    const choices = (a.questions ?? []).map((q, i) => {
        const options = q.choices.map((choice, j) => [j, j + 1 + '. ' + choice]);
        return select([['', '답을 선택하세요.'], ...options], current.answers?.[i] ?? '');
    });
    const actions = box('end');
    let busy = false;
    async function save(action) {
        if (busy) return;
        busy = true;
        const buttons = [...actions.querySelectorAll('button')];
        buttons.forEach((b) => (b.disabled = true));
        try {
            const selected = choices.map((c) => (c.value === '' ? -1 : Number(c.value)));
            if (action === 'SUBMIT' && selected.includes(-1)) throw new Error('모든 문제의 답을 선택하세요.');
            const data = { action, body: body.value.trim(), version: s?.version ?? 0 };
            if (choices.length) data.answers = selected;
            data.fileIds = await upload.upload();
            if (!document.contains(actions)) return;
            await submit(data);
            notify(action === 'SAVE' ? '임시 저장했어요.' : '제출했어요.');
            if (document.contains(actions)) await ctx.reload();
        } finally {
            busy = false;
            buttons.forEach((b) => (b.disabled = false));
        }
    }
    actions.append(
        button('임시 저장', () => save('SAVE')),
        button(
            ['RETURNED', 'WITHDRAWN'].includes(current.status) ? '다시 제출' : '제출하기',
            () => save('SUBMIT'),
            'primary',
            'send'
        )
    );
    if (!s || ['MISSING', 'DRAFT', 'WITHDRAWN'].includes(current.status)) {
        summary.replaceChildren(bar(title('내 답변'), history), result(current));
    }
    summary.append(
        ...choices.map((c, i) => label(i + 1 + '. ' + a.questions[i].prompt, c)),
        label('답변', body),
        addFiles(upload),
        actions
    );
    return summary;
}

function assess(ctx, a, s, tools) {
    const feedback = area('개별 피드백을 입력하세요.', s.feedback, 3);
    const score = number(s.score ?? '', a.points);
    const marks = (a.rubric ?? []).map((r, i) => number(s.marks?.[i] ?? '', r.points));
    function sum() {
        score.value = marks.reduce((total, m) => total + Number(m.value), 0).toFixed(2);
    }
    if (marks.length) {
        score.readOnly = true;
        marks.forEach((m) => {
            m.required = true;
            m.oninput = sum;
        });
        sum();
    }
    const edit = !ctx.course.archived && s.status === 'SUBMITTED' && a.kind !== 'EXAM';
    const view = stack(
        a.kind !== 'EXAM' && row(historyButton(a, s.userId)),
        evidence(a, s),
        tools.submissionTools(s),
        edit &&
            stack(
                ...marks.map((m, i) => label(a.rubric[i].label + ' · ' + a.rubric[i].points + '점 만점', m)),
                label('점수 · ' + a.points + '점 만점', score),
                label('피드백', feedback)
            )
    );
    async function save() {
        const body = { userId: s.userId, version: s.version, feedback: feedback.value.trim() };
        if (score.value !== '') body.score = Number(score.value);
        if (marks.length) body.marks = marks.map((m) => Number(m.value));
        await post(url(a) + '/return', body);
        notify('평가를 학생에게 반환했어요.');
        await ctx.reload();
    }
    modal(name(s), view, edit ? save : undefined, '반환하기');
}

function roster(ctx, a, tools) {
    const submitted = new Map((a.submissions ?? []).map((s) => [s.userId, s]));
    const status = select([
        ['', '전체 상태'],
        ['SUBMITTED', '제출'],
        ['MISSING', '미제출'],
        ['RETURNED', '반환'],
        ['LATE', '지각'],
    ]);
    const list = stack();
    function render() {
        const matches = [...submitted.values()].filter(
            (s) =>
                !status.value ||
                (status.value === 'LATE'
                    ? s.late
                    : status.value === 'MISSING'
                      ? ['MISSING', 'DRAFT', 'WITHDRAWN'].includes(s.status)
                      : status.value === s.status)
        );
        list.replaceChildren(
            paged(
                matches,
                (s) =>
                    box(
                        'line',
                        bar(
                            stack(el('strong', null, name(s)), result(s)),
                            button(
                                s.status === 'SUBMITTED' && a.kind !== 'EXAM' && !ctx.course.archived
                                    ? '평가하기'
                                    : '상세',
                                () => assess(ctx, a, s, tools),
                                'small'
                            )
                        )
                    ),
                name,
                '이름 또는 ID 검색'
            )
        );
    }
    status.onchange = render;
    render();
    return panel(bar(title('제출 현황'), label('상태', status)), list);
}

function exam(ctx, a) {
    const text = 'SOJ 시험 ' + a.examId + '번';
    const view = stack(
        title('코딩 시험'),
        a.examUrl ? external(text + ' 열기', a.examUrl) : note(text + '에 응시하세요.')
    );
    if (!staff(ctx.course)) {
        if (!account().examToken) view.append(note('시험 결과를 불러오려면 SOJ 연동 권한이 필요합니다.'));
        return view;
    }
    if (ctx.course.archived || !own(a)) return view;
    if (!account().examToken) view.append(note('시험 결과를 불러오려면 SOJ 연동 권한이 필요합니다.'));
    else
        view.append(
            row(
                button(
                    '시험 결과 동기화',
                    async () => {
                        const info = await post(url(a) + '/sync');
                        notify(
                            info.published
                                ? '공개된 시험 결과를 동기화했어요.'
                                : '시험 결과를 동기화했어요. 학생에게는 아직 공개되지 않습니다.'
                        );
                        await ctx.reload();
                    },
                    '',
                    'refresh'
                )
            )
        );
    return view;
}

export async function detail(ctx, activityId) {
    const a = await request('activities/' + activityId);
    if (a.courseId !== ctx.course.id) throw new Error('이 수업에 속하지 않는 활동입니다.');
    const teacher = staff(ctx.course);
    const visible = a.state === 'PUBLISHED';
    const edit = teacher && !ctx.course.archived;
    const postNow =
        edit &&
        a.state === 'DRAFT' &&
        button(
            a.kind === 'EXAM' ? '시험 공개 설정' : '지금 게시',
            () => {
                modal(
                    '게시 확인',
                    note(
                        a.kind === 'EXAM'
                            ? 'SOJ의 시험 시작 시각에 맞춰 공개합니다.'
                            : '배포 대상이 바로 이 게시물을 볼 수 있게 됩니다.'
                    ),
                    async () => {
                        await post(url(a) + '/publish');
                        await ctx.reload();
                    },
                    '게시'
                );
            },
            'primary'
        );
    const content = stack(
        bar(
            row(
                badge(kinds[a.kind]),
                !visible && badge(statuses[a.state], 'warm'),
                a.category && badge(a.category)
            ),
            row(
                edit && own(a) && a.kind !== 'EXAM' && button('재사용', () => reuse(ctx, a), 'small', 'copy'),
                postNow
            )
        ),
        el('h2', { className: 'headline' }, a.title),
        row(
            a.publishAt && note('공개 ' + dateTime(a.publishAt)),
            a.dueAt && note('마감 ' + dateTime(a.dueAt)),
            scored(a.kind) && badge(a.points + '점 만점')
        ),
        a.body && box('prose', a.body),
        (a.links ?? []).map((href) => external(href, href)),
        a.perStudentCopy && note('내 사본을 내려받은 뒤 작성한 파일을 첨부해 제출하세요.'),
        files(a.files)
    );
    if (a.rubric?.length)
        content.append(folder('평가 기준', ...a.rubric.map((r) => bar(r.label, r.points + '점'))));
    if (teacher && a.questions?.length)
        content.append(
            folder(
                '문제 및 정답',
                ...a.questions.map((q) =>
                    stack(
                        title(q.prompt),
                        ...q.choices.map((choice, i) => row(choice, i === q.answer && badge('정답', 'good')))
                    )
                )
            )
        );
    const tools = activityTools(a, teacher, ctx.course.archived);
    content.append(tools.view);
    if (a.kind === 'EXAM') content.append(exam(ctx, a));
    return stack(
        row(link('← 수업 활동으로', '#course/' + ctx.course.id + '/activities')),
        box('panel', content),
        visible &&
            scored(a.kind) &&
            (teacher ? (a.kind !== 'EXAM' || own(a)) && roster(ctx, a, tools) : panel(studentWork(ctx, a))),
        visible && comments(ctx, a)
    );
}
