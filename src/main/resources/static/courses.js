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
    role,
    modal,
    empty,
    badge,
    result,
    notify,
    paged,
    staff,
    check,
    checkbox,
    select,
} from './ui.js';
import { request, post, download } from './api.js';

const path = (c) => 'courses/' + c.id;
const fullName = (m) => (m.name || '사용자') + ' · ' + m.userId;
const isOwner = (c) => c.role === 'OWNER';
const isStudent = (m) => m.role === 'STUDENT';

export function picker(items, text, key = (m) => m.id, unit = '명') {
    const chosen = new Set();
    const count = note('선택 없음');
    const view = paged(
        items,
        (item) => {
            const id = key(item);
            const input = checkbox(chosen.has(id));
            input.onchange = () => {
                if (input.checked) chosen.add(id);
                else chosen.delete(id);
                count.textContent = chosen.size ? chosen.size + unit + ' 선택' : '선택 없음';
            };
            return check(text(item), input);
        },
        text,
        '이름 검색'
    );
    return { view: stack(count, view), ids: () => [...chosen] };
}

// Directory searches use server cursors. Selected users survive result and page changes.
function directory(types, single = false) {
    const groups = new Map(),
        users = new Map(),
        excluded = new Map();
    const kind = select(types);
    const query = field('이름 또는 검색어', { type: 'search', 'aria-label': '학교 명단 검색' });
    const chosen = box('row');
    const list = stack();
    let serial = 0;
    function paint() {
        chosen.replaceChildren();
        for (const [map, prefix] of [
            [groups, '그룹'],
            [users, '개인'],
            [excluded, '제외'],
        ]) {
            for (const [id, name] of map) {
                chosen.append(
                    button(
                        prefix + ' · ' + name + ' ×',
                        () => {
                            map.delete(id);
                            paint();
                        },
                        'small'
                    )
                );
            }
        }
    }
    async function search(afterId) {
        const key = kind.value;
        const group = key === 'groups';
        const seq = ++serial;
        const page = await post('directory/' + (group ? 'groups' : 'users') + '/search', {
            query: query.value.trim(),
            limit: 15,
            afterId,
        });
        if (seq !== serial) return;
        const target = group ? groups : key === 'exclude' ? excluded : users;
        list.replaceChildren();
        if (!page.items.length) list.append(note('검색 결과가 없습니다.'));
        for (const item of page.items) {
            const id = group ? item.groupId : item.userId;
            const text = (item.name || '이름 없음') + ' · ' + id;
            list.append(
                bar(
                    row(group && badge(item.kind), text),
                    button(
                        '선택',
                        () => {
                            if (single) target.clear();
                            if (!group) (target === users ? excluded : users).delete(id);
                            target.set(id, text);
                            paint();
                        },
                        'small'
                    )
                )
            );
        }
        if (page.nextAfterId != null) list.append(button('다음 결과', () => search(page.nextAfterId)));
    }
    const find = button('검색', () => search(), '', 'search');
    query.onkeydown = (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            find.click();
        }
    };
    kind.onchange = query.oninput = () => {
        serial++;
        list.replaceChildren();
    };
    list.classList.add('scroll');
    return {
        view: stack(types.length > 1 && label('추가 방법', kind), row(query, find), list, chosen),
        value: () => ({
            groupIds: [...groups.keys()],
            userIds: [...users.keys()],
            excludeUserIds: [...excluded.keys()],
        }),
    };
}

export function createCourse(openCreated) {
    const name = field('예) 1학년 정보', { required: true });
    const description = area('수업에서 무엇을 배우나요?', '', 2);
    const mode = select([
        ['SNAPSHOT', '현재 명단만 사용'],
        ['SYNC', '학교 그룹과 명단 동기화'],
    ]);
    const people = directory([
        ['groups', '학교 그룹'],
        ['users', '개별 학생'],
        ['exclude', '그룹에서 제외할 학생'],
    ]);
    modal(
        '수업 만들기',
        stack(
            label('수업 이름', name),
            label('설명', description),
            title('학생 초대'),
            note('지금은 비워 두고 나중에 초대 코드를 공유해도 돼요.'),
            people.view,
            label('그룹 명단 반영', mode)
        ),
        async () => {
            const course = await post('courses', {
                title: name.value.trim(),
                description: description.value.trim(),
                ...people.value(),
                mode: mode.value,
            });
            await openCreated(course);
        },
        '만들기'
    );
}

function manage(ctx, action, payload = {}) {
    return post(path(ctx.course) + '/manage', { action, revision: ctx.course.revision, ...payload });
}

function invite(course) {
    const hours = field('', { type: 'number', required: true, min: 1, max: 168, value: 24 });
    modal(
        '초대 코드 만들기',
        stack(note('새 코드를 만들면 기존 초대 코드가 만료돼요.'), label('유효 시간 (시간)', hours)),
        async () => {
            const { code } = await post(path(course) + '/invites', { hours: Number(hours.value) });
            const url = new URL('./', location.href);
            url.hash = 'join=' + encodeURIComponent(code);
            const urlBox = field('', { value: url.href, readOnly: true });
            const copy = button(
                '링크 복사',
                async (b) => {
                    urlBox.select();
                    try {
                        await navigator.clipboard.writeText(url.href);
                        b.textContent = '복사됨';
                    } catch {
                        b.textContent = '선택한 링크를 직접 복사하세요.';
                    }
                },
                '',
                'copy'
            );
            modal(
                '수업 초대',
                stack(
                    title(code),
                    label('초대 링크', urlBox),
                    copy,
                    note(hours.value + '시간 안에 수업에 참여할 학생에게만 공유하세요.')
                )
            );
        },
        '코드 만들기'
    );
}

function participant(ctx, action, heading, student) {
    const person = directory([['users', '학교 명단']], true);
    modal(
        heading,
        stack(
            student && note(fullName(student) + ' 학생의 보호자 중 학교가 확인한 계정만 연결할 수 있습니다.'),
            person.view
        ),
        async () => {
            const [userId] = person.value().userIds;
            if (!userId) throw new Error('명단에서 한 명을 선택해 주세요.');
            await manage(ctx, action, { userId, studentId: student?.userId });
            await ctx.reload();
        },
        '추가'
    );
}

function confirm(ctx, heading, prompt, action, payload, danger = true) {
    return button(
        heading,
        () =>
            modal(
                heading,
                note(prompt),
                async () => {
                    await manage(ctx, action, payload);
                    if (action === 'TRANSFER') ctx.jump('home');
                    else await ctx.reload(true);
                },
                heading
            ),
        danger ? 'small danger' : 'small'
    );
}

function groupEditor(ctx, students) {
    const name = field('예) 탐구 1조', { required: true });
    const members = picker(students, fullName, (item) => item.userId);
    modal(
        '소그룹 만들기',
        stack(label('그룹 이름', name), title('학생 선택'), members.view),
        async () => {
            const userIds = members.ids();
            if (!userIds.length) throw new Error('학생을 선택해 주세요.');
            await manage(ctx, 'GROUP', { name: name.value.trim(), userIds });
            await ctx.reload();
        },
        '만들기'
    );
}

export function membersView(ctx) {
    const c = ctx.course;
    const edit = staff(c) && !c.archived;
    const owner = edit && isOwner(c);
    const members = c.members ?? [];
    const students = members.filter(isStudent);
    const names = new Map(members.map((m) => [m.userId, fullName(m)]));
    const actions =
        edit &&
        row(
            owner && button('학생 추가', () => participant(ctx, 'ADD_STUDENT', '학생 추가'), '', 'plus'),
            owner && button('공동 교사 추가', () => participant(ctx, 'ADD_TEACHER', '공동 교사 추가')),
            button('초대 코드', () => invite(c), 'primary', 'send')
        );
    const list = paged(
        members,
        (m) => {
            const ops = row();
            const id = { userId: m.userId };
            if (owner && isStudent(m))
                ops.append(
                    button('보호자 연결', () => participant(ctx, 'GUARDIAN', '보호자 연결', m), 'small')
                );
            if (owner && m.role === 'TEACHER')
                ops.append(
                    confirm(
                        ctx,
                        '소유권 이전',
                        fullName(m) +
                            ' 교사에게 수업을 넘기면 이 수업의 관리 권한을 잃게 됩니다. 계속할까요?',
                        'TRANSFER',
                        id
                    )
                );
            if (isOwner(c) && (isStudent(m) || m.role === 'TEACHER'))
                ops.append(confirm(ctx, '제외', fullName(m) + ' 님을 이 수업에서 제외할까요?', 'REMOVE', id));
            return box('line', bar(row(badge(role[m.role]), fullName(m)), ops));
        },
        (m) => fullName(m) + ' ' + role[m.role],
        '이름 또는 ID 검색'
    );
    const view = stack(bar(row(title('구성원'), badge(members.length)), actions), box('panel', list));
    if (!staff(c)) return view;
    const groups = c.groups ?? [];
    view.append(
        bar(
            title('소그룹'),
            edit &&
                students.length > 0 &&
                button('소그룹 만들기', () => groupEditor(ctx, students), '', 'plus')
        ),
        groups.length
            ? paged(
                  groups,
                  (g) =>
                      box(
                          'panel',
                          title(g.name),
                          note(g.userIds.map((id) => names.get(id) || id).join(', '))
                      ),
                  (g) => g.name
              )
            : empty('등록된 소그룹이 없습니다.', 'user')
    );
    const guardians = c.guardians ?? [];
    view.append(
        title('보호자 연결'),
        guardians.length
            ? paged(guardians, (g) => {
                  const userId = g.userId ?? g.guardianId;
                  return box(
                      'panel',
                      bar(
                          stack(
                              names.get(g.studentId) || g.studentId,
                              note('보호자 · ' + (g.name || '') + ' ' + userId)
                          ),
                          isOwner(c) &&
                              confirm(
                                  ctx,
                                  '연결 해제',
                                  '이 학생의 보호자 요약 공유를 중단할까요?',
                                  'REVOKE_GUARDIAN',
                                  { userId, studentId: g.studentId }
                              )
                      )
                  );
              })
            : note(
                  owner
                      ? '학생 옆의 보호자 연결을 눌러 해당 학생의 학습 요약을 공유할 수 있어요.'
                      : '연결된 보호자가 없습니다.'
              )
    );
    return view;
}

function configure(ctx) {
    const c = ctx.course;
    const name = field('', { value: c.title, required: true });
    const description = area('', c.description, 2);
    const posting = select(
        [
            ['TEACHERS', '교사만'],
            ['ALL', '모든 구성원'],
        ],
        c.posting
    );
    const rows = stack();
    function add(category = '', weight = '') {
        const text = field('분류', { value: category, required: true, 'aria-label': '분류' });
        const percent = field('비중', {
            type: 'number',
            min: 1,
            max: 100,
            required: true,
            value: weight,
            'aria-label': '비중',
        });
        const entry = row(
            text,
            percent,
            '%',
            glyph('close', '분류 삭제', () => entry.remove())
        );
        rows.append(entry);
    }
    for (const [key, value] of Object.entries(c.weights ?? {})) add(key, value);
    modal(
        '기본 설정',
        stack(
            label('수업 이름', name),
            label('설명', description),
            label('스트림 글쓰기', posting),
            bar(
                title('성적 가중치'),
                button('분류 추가', () => add(), 'small', 'plus')
            ),
            note('분류를 추가하면 비중의 합을 100%로 맞춰 주세요.'),
            rows
        ),
        async () => {
            const weights = Object.create(null);
            for (const entry of rows.children) {
                const [key, value] = entry.querySelectorAll('input');
                const category = key.value.trim();
                if (!category || category in weights) throw new Error('분류 이름이 비었거나 중복됐습니다.');
                weights[category] = Number(value.value);
            }
            if (rows.childElementCount && Object.values(weights).reduce((sum, w) => sum + w, 0) !== 100)
                throw new Error('비중의 합은 100%여야 합니다.');
            await manage(ctx, 'SETTINGS', {
                title: name.value.trim(),
                description: description.value.trim(),
                posting: posting.value,
                weights,
            });
            await ctx.reload(true);
        }
    );
}

function addOption(ctx, period) {
    const name = field('', { required: true });
    const start = field('', { type: 'date', required: true }),
        end = field('', { type: 'date', required: true });
    start.onchange = () => {
        end.min = start.value;
    };
    modal(
        period ? '평가 기간 추가' : '주제 추가',
        stack(label('이름', name), period && row(label('시작일', start), label('종료일', end))),
        async () => {
            await manage(ctx, period ? 'PERIOD' : 'TOPIC', {
                name: name.value.trim(),
                startDate: start.value || undefined,
                endDate: end.value || undefined,
            });
            await ctx.reload();
        },
        '추가'
    );
}

export function settingsView(ctx) {
    const c = ctx.course;
    const saveAs = (action, text) =>
        button(text, () => {
            const name = field('', { value: c.title, required: true });
            modal(
                text,
                stack(
                    label('이름', name),
                    note(
                        '내가 수업 전체에 배포한 일반 활동만 복제합니다. 개별 배정, 업로드한 파일과 시험 정보는 제외됩니다.'
                    ),
                    action === 'TEMPLATE' &&
                        note(
                            '다른 교사도 이 템플릿을 사용할 수 있어요. 게시물과 링크에 개인정보가 없는지 확인하세요.'
                        )
                ),
                async () => {
                    const result = await manage(ctx, action, { title: name.value.trim() });
                    if (action === 'COPY') return ctx.openCreated(result);
                    notify('템플릿을 저장했어요.');
                },
                text
            );
        });
    return stack(
        bar(
            title('수업 관리'),
            row(saveAs('COPY', '수업 복사'), isOwner(c) && !c.archived && saveAs('TEMPLATE', '템플릿 공유'))
        ),
        box(
            'panel',
            bar(
                stack(
                    title('기본 설정'),
                    note(
                        c.posting === 'ALL'
                            ? '모든 구성원이 글을 쓸 수 있습니다.'
                            : '교사만 글을 쓸 수 있습니다.'
                    ),
                    note(
                        Object.entries(c.weights ?? {})
                            .map(([key, w]) => key + ' ' + w + '%')
                            .join(' · ') || '성적 가중치 없음'
                    )
                ),
                isOwner(c) && !c.archived && button('수정', () => configure(ctx))
            )
        ),
        ...['주제', '평가 기간'].map((text, i) =>
            box(
                'panel',
                stack(
                    bar(
                        title(text),
                        !c.archived && button(text + ' 추가', () => addOption(ctx, i === 1), 'small', 'plus')
                    ),
                    row(
                        (i ? c.periods : c.topics)?.map((o) =>
                            badge(i ? o.name + ' · ' + o.startDate + ' ~ ' + o.endDate : o.name)
                        ) ?? []
                    )
                )
            )
        ),
        isOwner(c) &&
            box(
                'panel',
                bar(
                    stack(
                        title('수업 보관'),
                        note('보관한 수업은 보관된 수업 메뉴에서 다시 열 수 있습니다.')
                    ),
                    c.archived
                        ? confirm(ctx, '복원', '수업을 다시 활성화할까요?', 'RESTORE', {}, false)
                        : confirm(ctx, '보관', '이 수업을 보관할까요?', 'ARCHIVE', {})
                )
            )
    );
}

export async function gradeView(ctx) {
    const c = ctx.course;
    const period = select([['', '전체 기간'], ...(c.periods ?? []).map((p) => [p.id, p.name])]);
    const records = stack();
    const url = path(c) + '/grades';
    const csv = row();
    let iteration = 0;
    async function load() {
        const step = ++iteration;
        records.replaceChildren(note('성적을 불러오는 중…'));
        try {
            const filter = period.value ? '?periodId=' + period.value : '';
            if (staff(c))
                csv.replaceChildren(
                    download(url + '.csv' + filter, period.options[period.selectedIndex].text + ' 성적.csv')
                );
            const { items } = await request(url + filter);
            if (step !== iteration) return;
            records.replaceChildren(
                paged(
                    items,
                    (person) => {
                        const grades = person.grades ?? [];
                        const open = () =>
                            modal(
                                fullName(person) + ' 성적',
                                paged(
                                    grades,
                                    (g) =>
                                        box(
                                            'line',
                                            bar(
                                                stack(
                                                    c.role === 'GUARDIAN'
                                                        ? g.title
                                                        : link(
                                                              g.title,
                                                              '#course/' + c.id + '/activity/' + g.activityId
                                                          ),
                                                    note(g.maxPoints + '점 만점'),
                                                    c.role !== 'GUARDIAN' && g.feedback && note(g.feedback)
                                                ),
                                                result(g)
                                            )
                                        ),
                                    (g) => g.title,
                                    '활동 이름 검색'
                                )
                            );
                        return box(
                            'panel',
                            bar(
                                stack(
                                    row(
                                        title(fullName(person)),
                                        badge(
                                            person.average == null
                                                ? '평가 전'
                                                : '평균 ' + Number(person.average).toFixed(1) + '점',
                                            'good'
                                        )
                                    ),
                                    note(
                                        '제출 ' +
                                            person.submitted +
                                            '개 · 미제출 ' +
                                            person.missing +
                                            '개 · 지각 ' +
                                            person.late +
                                            '개'
                                    )
                                ),
                                grades.length > 0 && button('활동별 성적', open)
                            )
                        );
                    },
                    fullName
                )
            );
        } catch (error) {
            if (error.name !== 'AbortError' && step === iteration)
                records.replaceChildren(note(error.message), row(button('다시 시도', load)));
        }
    }
    period.onchange = load;
    await load();
    return stack(
        bar(title(c.role === 'GUARDIAN' ? '학생별 학습 요약' : '성적'), row(label('평가 기간', period), csv)),
        records
    );
}
