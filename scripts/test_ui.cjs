// NODE_PATH must point to a Playwright installation with Chromium. No real API or user data is used.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const base = 'http://127.0.0.1:8083/api/scl/';
const assets = path.resolve(__dirname, '../src/main/resources/static');
const artifacts = process.env.SCL_UI_SCREENSHOTS;
const students = Array.from({ length: 2000 }, (_, i) => ({
    userId: i + 2,
    name: '학생 ' + (i + 1),
    role: 'STUDENT',
}));
const main = {
    id: 1,
    title: '정보와 알고리즘',
    description: '2학년 3반 · 금요일 3교시',
    revision: 1,
    posting: 'ALL',
    topics: [{ id: 1, name: '알고리즘' }],
    groups: [{ id: 5, name: '탐구 1조', userIds: [2, 3] }],
    periods: [],
    weights: {},
};
const list = [
    main,
    ...['현대 문학', '물리학 실험', '융합 수학', '미술 창작', '생활과 윤리'].map((title, i) => ({
        id: i + 2,
        title,
        description: '2학년 3반 · ' + ['월', '화', '수', '목', '금'][i] + '요일 2교시',
    })),
];
const activity = {
    courseId: 1,
    id: 11,
    title: '정렬 알고리즘 비교',
    kind: 'ASSIGNMENT',
    points: 100,
    topicId: 1,
    state: 'PUBLISHED',
    body: '두 알고리즘의 시간 복잡도를 비교해 보세요.',
    dueAt: '2027-04-12T04:00:00Z',
    links: ['https://example.org/lesson'],
    files: [],
    comments: [],
    authorId: 1,
    rubric: [{ label: '정확도', points: 100 }],
    own: true,
};
const quiz = {
    ...activity,
    id: 12,
    title: '알고리즘 퀴즈',
    kind: 'QUIZ',
    rubric: [],
    questions: [{ prompt: '다음 중 가장 작은 수는?', choices: ['1', '2'] }],
};
const exam = { ...activity, id: 13, kind: 'EXAM', title: '중간 코딩 시험', examId: 7 };
const alerts = [
    { id: 11, activityId: 11, courseId: 1, createdAt: '2026-01-10T00:00:00Z', body: '새 활동이 있습니다.' },
];

const activityTools = [
    { key: 'DOCUMENT', kind: 'DOCUMENT', label: '공동 문서' },
    { key: 'MEETING', kind: 'MEETING', label: '화상 수업' },
    { key: 'AI', kind: 'AI', label: '학습 질문' },
    { key: 'ORIGINALITY', kind: 'ORIGINALITY', label: '독창성 보고서' },
    { key: 'SIS', kind: 'SIS', label: '학사 성적 전송' },
];
const roomIds = new Map([
    [82, [2, 3]],
    [83, [3, 4]],
]);
function selectedMembers(data) {
    const included = new Set([...data.groupIds.flatMap((id) => roomIds.get(id)), ...data.userIds]);
    return students.filter((s) => included.has(s.userId) && !data.excludeUserIds.includes(s.userId));
}

async function test(browser) {
    const page = await browser.newPage({
        viewport: { width: 1366, height: 820 },
        locale: 'ko-KR',
        timezoneId: 'Asia/Seoul',
    });
    page.setDefaultTimeout(5000);
    const errors = [],
        requests = [];
    let session,
        expired = false,
        refreshAllowed = true,
        failUpload = true,
        renewal = 0,
        returned = false,
        quizAnswer;
    let blockToolList = false;
    let aiFailures = 1;
    const created = new Map();
    let submission = {
        userId: 2,
        name: '학생 1',
        status: 'SUBMITTED',
        version: 1,
        body: '정렬 비교',
        files: [],
    };
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
        if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource'))
            errors.push(msg.text());
    });
    await page.route('**/*', async (route) => {
        const req = route.request();
        try {
            assert(req.url().startsWith(base), '외부 요청 ' + req.url());
            const key = req.url().slice(base.length);
            if (!key || /^[a-z]+\.(svg|js|css|html)$/.test(key)) {
                await route.fulfill({ path: path.join(assets, key || 'index.html') });
                return;
            }
            const data = req.postDataJSON();
            requests.push({ key, data, method: req.method() });
            const send = (json, status = 200) => route.fulfill({ json, status });
            if (key === 'session') {
                session = {
                    token: 'delegation',
                    logoutKey: 'logout',
                    userId: data.teacher ? 1 : data.loginId === 'guardian' ? 4 : 2,
                    name: data.teacher ? '김선생' : '학생 1',
                    teacher: data.teacher,
                    examToken: 'soj-session',
                };
                expired = false;
                return send(session);
            }
            if (key === 'logout') return send({});
            if (key === 'session/refresh') {
                renewal++;
                await new Promise((resolve) => setTimeout(resolve, 35));
                if (!refreshAllowed) return send({}, 401);
                session.token = 'renewed-' + renewal;
                expired = false;
                return send(session);
            }
            assert.equal(req.headers()['x-teaching'], session.teacher ? 'true' : undefined, key);
            assert.equal(req.headers()['x-exam-token'], session.examToken, key);
            const valid = !expired && req.headers().authorization === 'Bearer ' + session.token;
            if (!valid) return send({}, 401);
            const role = session.teacher ? 'OWNER' : session.userId === 4 ? 'GUARDIAN' : 'STUDENT';
            if (key === 'courses' && data) {
                if (data.title === main.title) return send(main);
                const fresh = { ...main, id: 7 + created.size, title: data.title, role };
                created.set(fresh.id, { fresh, data, snapshot: selectedMembers(data) });
                return send(fresh);
            }
            if (key === 'courses/7' || key === 'courses/8') {
                const { fresh, data, snapshot } = created.get(Number(key.slice(-1)));
                return send({ ...fresh, members: data.mode === 'SYNC' ? selectedMembers(data) : snapshot });
            }
            if (key === 'courses/7/activities' || key === 'courses/8/activities') return send({ items: [] });
            if (key === 'courses') return send({ items: list.map((c) => ({ ...c, role })) });
            if (key === 'courses/1') return send({ ...main, role, members: session.teacher ? students : [] });
            if (key === 'courses/1/activities') return send({ items: [activity, quiz, exam] });
            if (key === 'courses/1/grades')
                return send({
                    items: [
                        {
                            userId: 2,
                            name: '학생 1',
                            average: 90,
                            submitted: 1,
                            missing: 0,
                            late: 0,
                            grades: [
                                {
                                    activityId: 11,
                                    title: activity.title,
                                    score: 90,
                                    maxPoints: 100,
                                    status: 'RETURNED',
                                },
                            ],
                        },
                    ],
                });
            if (key === 'courses/1/invites') return send({ code: 'invitation' });
            if (key === 'courses/1/manage') return send({ id: 1, revision: 2 });
            if (key === 'activities/11')
                return send({ ...activity, submissions: submission ? [submission] : [] });
            if (key === 'activities/12')
                return send({ ...quiz, submissions: quizAnswer ? [quizAnswer] : [] });
            if (key === 'activities/13') return send({ ...exam, submissions: [] });
            if (key === 'activities/11/tools') {
                if (blockToolList) return send({}, 503);
                return send({
                    items: session.teacher
                        ? activityTools
                        : activityTools.filter((t) => ['DOCUMENT', 'AI'].includes(t.kind)),
                });
            }
            if (key === 'activities/12/tools') return send({ items: [] });
            if (key === 'activities/11/tools/ORIGINALITY' || key === 'activities/11/tools/SIS')
                return send({ text: '전송 완료' });
            if (key === 'activities/11/tools/DOCUMENT')
                return send({ url: 'https://school.example.org/documents/11' });
            if (key === 'activities/11/tools/MEETING')
                return send({
                    url: count(key) === 1 ? 'http://untrusted.example.org/' : 'https://meet.example.org/room',
                });
            if (key === 'activities/11/tools/AI') {
                if (aiFailures-- > 0) return send({ message: '도구를 사용할 수 없습니다.' }, 503);
                return send({ text: '<b>학습 답변</b>' });
            }
            if (key === 'activities/13/sync') return send({});
            if (key === 'activities/11/return') {
                returned = true;
                submission = { ...submission, ...data, version: data.version + 1, status: 'RETURNED' };
                return send({});
            }
            if (key === 'files') {
                if (failUpload) {
                    failUpload = false;
                    return send({ message: '파일 전송 실패' }, 413);
                }
                return send({ id: 111, name: data.name });
            }
            if (key === 'activities/11/submit' || key === 'activities/12/submit') {
                const result = {
                    ...(submission ?? {}),
                    userId: 2,
                    version: 2,
                    files: [],
                    ...data,
                    status: { SAVE: 'DRAFT', SUBMIT: 'SUBMITTED', WITHDRAW: 'WITHDRAWN' }[data.action],
                };
                if (key === 'activities/11/submit') submission = result;
                else quizAnswer = { ...result, status: 'RETURNED', score: 100 };
                return send(result);
            }
            if (key === 'activities/11/comments') {
                activity.comments.push({
                    userId: session.userId,
                    body: data.body,
                    createdAt: '2026-01-10T00:00:00Z',
                });
                return send({});
            }
            if (key === 'directory/groups/search')
                return send({
                    items:
                        data.query === '동아리'
                            ? [{ groupId: 83, name: '과학 동아리', kind: 'CLUB' }]
                            : [{ groupId: 82, name: '2학년 3반', kind: 'CLASS' }],
                });
            if (key === 'directory/users/search')
                return send({ items: students.filter((s) => s.name === data.query) });
            if (key === 'join') return send(main);
            if (key === 'blocked') return send({ message: '권한 비활성' }, 403);
            if (key === 'notifications') return send({ items: alerts });
            if (key === 'notifications/11/read') return send({ read: true });
            if (key === 'calendar' || key === 'todo') return send({ items: [activity] });
            if (key === 'templates') return send({ items: [] });
            throw new Error('예상하지 못한 API 호출 ' + key);
        } catch (e) {
            errors.push(e.message);
            await route.abort();
        }
    });
    const btn = (name, root = page) => root.getByRole('button', { name, exact: true });
    const tab = (name) => page.getByRole('link', { name, exact: true });
    const modal = page.locator('dialog[open]');
    const count = (path) => requests.filter((r) => r.key === path).length;
    const last = (path) => requests.filter((r) => r.key === path && r.method === 'POST').at(-1)?.data;
    const shot = async (name) => {
        if (artifacts) await page.screenshot({ path: path.join(artifacts, name + '.png'), fullPage: true });
        assert.equal(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true,
            name + ' overflow'
        );
        const root = (await modal.count()) ? modal.last() : page.locator('body');
        assert.equal(
            await root.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
            true,
            name + ' content overflow'
        );
        assert.deepEqual(errors, [], name);
    };
    const login = async (id, teacher = false) => {
        if (teacher) await page.locator('[value=teacher]').check();
        await page.locator('[name=loginId]').fill(id);
        await page.locator('[name=password]').fill('fictional');
        await btn('로그인').click();
        await page.locator('#workspace').waitFor();
    };
    const mobile = (width) => page.setViewportSize({ width, height: 844 });
    await page.goto(base);
    await shot('signin');
    await mobile(390);
    await shot('signin-mobile');
    await mobile(1366);
    await login('teacher', true);
    await page.locator('.course-card').first().waitFor();
    await shot('courses');
    // Both modes use the same overlapping groups, explicit addition and exclusion.
    // Only the synchronized roster should reflect a later source group change.
    for (const mode of ['SNAPSHOT', 'SYNC']) {
        await btn('수업 만들기').click();
        await modal.getByLabel('수업 이름').fill('명단 검증 ' + mode);
        const add = async (type, query) => {
            await modal.getByLabel('추가 방법').selectOption(type);
            await modal.getByLabel('학교 명단 검색').fill(query);
            await btn('검색', modal).click();
            await btn('선택', modal).click();
        };
        await add('groups', '2학년');
        await add('groups', '동아리');
        await add('groups', '동아리');
        await add('users', '학생 4');
        await add('users', '학생 1');
        await add('exclude', '학생 1');
        await modal.getByLabel('그룹 명단 반영').selectOption(mode);
        await btn('만들기', modal).click();
        await modal.waitFor({ state: 'hidden' });
        await page.getByRole('heading', { name: '명단 검증 ' + mode }).waitFor();
        const data = last('courses');
        assert.deepEqual(data.groupIds, [82, 83]);
        assert.deepEqual(data.userIds, [5]);
        assert.deepEqual(data.excludeUserIds, [2]);
        assert.equal(data.mode, mode);
        await tab('구성원').click();
        await btn('학생 추가').waitFor();
        assert.equal(await page.locator('.line').count(), 3);
        assert.equal(await page.locator('.line').filter({ hasText: '학생 1 · 2' }).count(), 0);
        await page.locator('.line').filter({ hasText: '학생 4 · 5' }).waitFor();
        roomIds.set(83, [3, 4, 6]);
        await Promise.all([
            page.waitForResponse((r) => r.url().endsWith(mode === 'SYNC' ? '/courses/8' : '/courses/7')),
            btn('새로고침').click(),
        ]);
        await btn('학생 추가').waitFor();
        assert.equal(await page.locator('.line').count(), mode === 'SYNC' ? 4 : 3);
        roomIds.set(83, [3, 4]);
    }
    await btn('수업 만들기').click();
    await modal.getByLabel('수업 이름').fill(main.title);
    await modal.getByLabel('학교 명단 검색').fill('2학년');
    await btn('검색', modal).click();
    await btn('선택', modal).click();
    await btn('만들기', modal).click();
    await tab('구성원').click();
    await btn('학생 추가').waitFor();
    assert.deepEqual(last('courses/1/activities') ?? null, null);
    assert.deepEqual(last('courses').groupIds, [82]);
    assert.equal(await page.locator('.line').count(), 30);
    await page.getByPlaceholder('이름 또는 ID 검색').fill('학생 2000');
    assert.equal(await page.locator('.line').count(), 1);
    await shot('members');
    await btn('초대 코드').click();
    await btn('코드 만들기').click();
    await modal.getByLabel('초대 링크').waitFor();
    assert.equal(await modal.getByLabel('초대 링크').inputValue(), base + '#join=invitation');
    await btn('창 닫기').click();
    await tab('수업 활동').click();
    await btn('활동 만들기').click();
    await modal.getByLabel('제목').fill('배열 실습');
    await modal.getByLabel('배포 대상').selectOption('groups');
    await modal.getByText('탐구 1조').click();
    await modal.getByLabel('마감 시각').fill('2027-05-01T14:30');
    await mobile(360);
    await shot('editor-mobile');
    await btn('저장', modal).click();
    await modal.waitFor({ state: 'hidden' });
    assert.equal(last('courses/1/activities').dueAt, '2027-05-01T05:30:00.000Z');
    assert.deepEqual(last('courses/1/activities').groupIds, [5]);
    await mobile(1366);
    await btn('활동 만들기').click();
    await modal.getByLabel('유형').selectOption('EXAM');
    assert.equal(await modal.getByLabel('총점').isVisible(), false);
    assert.equal(await modal.getByLabel('마감 시각').isVisible(), false);
    await modal.getByLabel('SOJ 시험 번호').fill('7');
    await modal.getByLabel('제목').fill(exam.title);
    expired = true;
    refreshAllowed = false;
    await btn('저장', modal).click();
    await page.getByText(/세션이 만료/).waitFor();
    await login('teacher');
    assert.equal(await modal.getByLabel('제목').inputValue(), exam.title);
    await btn('저장', modal).click();
    await modal.waitFor({ state: 'hidden' });
    assert.equal(last('courses/1/activities').examId, 7);
    assert.equal(last('courses/1/activities').dueAt, undefined);
    assert.equal(last('courses/1/activities').points, undefined);
    await page.getByText(activity.title, { exact: true }).click();
    await btn('화상 수업').click();
    await page.getByText(/사용할 수 있는 링크나 결과/).waitFor();
    assert.equal(await page.locator('a[href*="untrusted"]').count(), 0);
    assert.deepEqual(last('activities/11/tools/MEETING'), {});
    await btn('화상 수업').click();
    await modal.getByRole('link', { name: /meet.example.org/ }).waitFor();
    await btn('창 닫기', modal).click();
    assert.equal(await btn('독창성 보고서').count(), 0);
    await btn('평가하기').click();
    await modal.getByLabel('정확도').fill('90');
    await modal.getByLabel('피드백').fill('비교 과정이 정확해요.');
    await btn('독창성 보고서', modal).click();
    await modal
        .last()
        .getByText(/제출 본문을 외부/)
        .waitFor();
    assert.equal(await btn('학사 성적 전송').count(), 0);
    await btn('확인 후 전송', modal.last()).click();
    assert.equal(count('activities/11/tools/ORIGINALITY'), 0);
    await btn('취소', modal.last()).click();
    assert.equal(count('activities/11/tools/ORIGINALITY'), 0);
    await btn('독창성 보고서', modal).click();
    await modal.last().getByRole('checkbox').check();
    await btn('확인 후 전송', modal.last()).click();
    await modal.last().getByText('전송 완료').waitFor();
    assert.deepEqual(last('activities/11/tools/ORIGINALITY'), { userId: 2, version: 1 });
    await btn('창 닫기', modal.last()).click();
    assert.equal(await modal.getByLabel('정확도').inputValue(), '90');
    assert.equal(await modal.getByLabel('피드백').inputValue(), '비교 과정이 정확해요.');
    await btn('반환하기', modal).click();
    await modal.waitFor({ state: 'hidden' });
    assert(returned);
    assert.equal(submission.score, 90);
    assert.deepEqual(submission.marks, [90]);
    await btn('상세').click();
    await btn('학사 성적 전송', modal).click();
    await modal
        .last()
        .getByText(/반환된 성적\(90점\)/)
        .waitFor();
    assert.equal(count('activities/11/tools/SIS'), 0);
    await modal.last().getByRole('checkbox').check();
    await btn('확인 후 전송', modal.last()).click();
    await modal.last().getByText('전송 완료').waitFor();
    assert.deepEqual(last('activities/11/tools/SIS'), { userId: 2, version: 2 });
    await btn('창 닫기', modal.last()).click();
    await btn('창 닫기', modal).click();
    await tab('수업 활동').click();
    await page.getByText(exam.title, { exact: true }).click();
    await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/sync')),
        btn('시험 결과 동기화').click(),
    ]);
    assert.equal(count('activities/13/tools'), 0);
    await tab('성적').click();
    await btn('활동별 성적').click();
    await modal.getByText('90점').waitFor();
    await btn('창 닫기').click();
    await tab('수업 관리').click();
    await btn('주제 추가').click();
    await modal.getByLabel('이름').fill('구조화');
    await btn('추가', modal).click();
    await modal.waitFor({ state: 'hidden' });
    assert.equal(last('courses/1/manage').action, 'TOPIC');
    await btn('로그아웃').click();
    submission = null;
    await mobile(375);
    await page.goto(base + '#join=sample-code');
    await login('student');
    assert.equal(await modal.locator('input').inputValue(), 'sample-code');
    blockToolList = true;
    await btn('참여하기', modal).click();
    await page.getByText(activity.title, { exact: true }).click();
    await btn('제출하기').waitFor();
    assert.equal(await tab('수업 관리').count(), 0);
    await shot('submission-mobile');
    const draft = '학생이 작성한 답변';
    await page.getByLabel('답변').fill(draft);
    blockToolList = false;
    await btn('도구 다시 불러오기').click();
    await btn('공동 문서').click();
    const docLink = modal.locator('a');
    await docLink.waitFor();
    assert.equal(await docLink.getAttribute('href'), 'https://school.example.org/documents/11');
    assert.equal(await docLink.getAttribute('rel'), 'noopener noreferrer');
    assert.deepEqual(last('activities/11/tools/DOCUMENT'), {});
    await btn('창 닫기', modal).click();
    for (const key of ['독창성 보고서', '학사 성적 전송', '화상 수업'])
        assert.equal(await btn(key).count(), 0);
    await btn('학습 질문').click();
    const prompt = modal.getByLabel('AI 질문');
    assert.equal(await prompt.getAttribute('maxlength'), '2000');
    await modal.getByText(/개인정보를 입력하지 마세요/).waitFor();
    await prompt.fill('가'.repeat(2001));
    assert.equal((await prompt.inputValue()).length, 2000);
    await prompt.fill('   ');
    await btn('질문 보내기', modal).click();
    await modal.getByText(/2,000자 이하/).waitFor();
    assert.equal(count('activities/11/tools/AI'), 0);
    await prompt.fill('병합 정렬을 설명해 주세요.');
    await btn('질문 보내기', modal).click();
    await modal.getByText('도구를 사용할 수 없습니다.').waitFor();
    assert.equal(await prompt.inputValue(), '병합 정렬을 설명해 주세요.');
    await shot('ai-mobile');
    await btn('질문 보내기', modal).click();
    await modal.getByText('<b>학습 답변</b>', { exact: true }).waitFor();
    assert.deepEqual(last('activities/11/tools/AI'), { prompt: '병합 정렬을 설명해 주세요.' });
    assert.equal(await modal.locator('b').count(), 0);
    await btn('창 닫기', modal).click();
    assert.equal(await page.getByLabel('답변').inputValue(), draft);
    await page.getByLabel('댓글 작성').fill('<b>글자 그대로</b>');
    await btn('댓글 등록').click();
    await page.getByText('<b>글자 그대로</b>', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('답변').inputValue(), draft);
    await page
        .getByLabel('파일 첨부')
        .setInputFiles({ name: '답안.txt', mimeType: 'text/plain', buffer: Buffer.from('answer') });
    await btn('제출하기').click();
    await page.getByText('파일 전송 실패', { exact: true }).waitFor();
    assert.equal(count('activities/11/submit'), 0);
    assert.equal(await page.getByLabel('답변').inputValue(), draft);
    expired = true;
    refreshAllowed = false;
    await btn('제출하기').click();
    await page.getByText(/세션이 만료/).waitFor();
    await login('student');
    assert.equal(await page.getByLabel('답변').inputValue(), draft);
    await btn('제출하기').evaluate((el) => {
        el.click();
        el.click();
    });
    await btn('제출 회수').click();
    assert.equal(count('activities/11/submit'), 1);
    assert.deepEqual(last('activities/11/submit').fileIds, [111]);
    await btn('회수', modal).click();
    await btn('다시 제출').waitFor();
    assert.equal(submission.status, 'WITHDRAWN');
    await tab('수업 활동').click();
    await page.getByText(quiz.title, { exact: true }).click();
    await page.getByLabel(/가장 작은 수/).selectOption('0');
    assert.equal(await page.locator('.tool-section').count(), 0);
    await btn('제출하기').click();
    await btn('다시 제출').waitFor();
    assert.deepEqual(quizAnswer.answers, [0]);
    await btn('메뉴 열기').click();
    await tab('알림').click();
    await btn('읽음 표시').click();
    await btn('읽음 표시').waitFor({ state: 'hidden' });
    assert.equal(requests.at(-1).method, 'PUT');
    assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    const before403 = renewal;
    const status = await page.evaluate(async () => {
        const { request } = await import('./api.js');
        return request('blocked').catch((err) => err.status);
    });
    assert.equal(status, 403);
    assert.equal(renewal, before403);
    expired = true;
    refreshAllowed = true;
    const initialRenew = renewal;
    await page.evaluate(async () => {
        const { request } = await import('./api.js');
        await Promise.all(['calendar', ...Array(30).fill('todo')].map((key) => request(key)));
    });
    assert.equal(count('todo'), 2);
    assert.equal(count('calendar'), 2);
    assert.equal(renewal - initialRenew, 1);
    await btn('메뉴 열기').click();
    await btn('로그아웃').click();
    await login('guardian');
    await page.locator('.course-card').first().click();
    await tab('보호자 요약').waitFor();
    await btn('활동별 성적').click();
    await shot('guardian-mobile');
    assert.equal(await modal.locator('a').count(), 0);
    assert.equal(await tab('구성원').count(), 0);
    await btn('창 닫기').click();
    assert.deepEqual(errors, []);
    console.log(
        'SNAPSHOT and SYNC, group union, inclusion/exclusion, five external tool flows and consent passed.'
    );
    console.log(
        'Chromium UI checks passed. 30 concurrent reads + 1 second path = 2 unique reads per delegation, 1 refresh.'
    );
    await mobile(1366);
    console.log(
        await page.evaluate(async (rows) => {
            const { box, paged, bar, badge } = await import('./ui.js');
            const host = document.getElementById('main');
            const draw = (student) => box('line', bar(badge('학생'), student.name + ' · ' + student.userId));
            function measure(paging) {
                const start = performance.now();
                const list = paging ? paged(rows, draw, (s) => s.name) : box('stack', ...rows.map(draw));
                host.replaceChildren(list);
                const h = host.offsetHeight;
                return { ms: performance.now() - start, nodes: host.getElementsByTagName('*').length, h };
            }
            const first = measure(false);
            const baseline = host.querySelector('.line').textContent;
            const sample = measure(true);
            if (host.querySelector('.line').textContent !== baseline) throw new Error('렌더링 결과 불일치');
            const full = [],
                sliced = [];
            for (let i = 0; i < 20; i++) {
                full.push(measure(false).ms);
                sliced.push(measure(true).ms);
            }
            const stats = (times, nodes) => {
                times.sort((a, b) => a - b);
                return {
                    nodeCount: nodes,
                    medianMs: ((times[9] + times[10]) / 2).toFixed(1),
                    p95Ms: times[18].toFixed(1),
                };
            };
            return {
                fixture: rows.length,
                rounds: full.length,
                full: stats(full, first.nodes),
                paged: stats(sliced, sample.nodes),
            };
        }, students)
    );
}

(async () => {
    const browser = await chromium.launch();
    try {
        await test(browser);
    } finally {
        await browser.close();
    }
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
