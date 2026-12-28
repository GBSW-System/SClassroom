import {
    $,
    el,
    box,
    row,
    bar,
    stack,
    title,
    label,
    field,
    button,
    glyph,
    icon,
    note,
    link,
    role,
    tone,
    modal,
    empty,
    badge,
    result,
    dateTime,
    dateInput,
    notify,
    paged,
    staff,
    kinds,
} from './ui.js';
import { account, startSession, logout, request, post } from './api.js';
import { createCourse, membersView, settingsView, gradeView } from './courses.js';
import { activityList, detail } from './activities.js';

let courses = [],
    revision = 0,
    joinCode = '';
const navItems = {
    home: '내 수업',
    list: '할 일',
    calendar: '일정',
    bell: '알림',
    templates: '수업 템플릿',
    archive: '보관된 수업',
};
const route = () => location.hash.slice(1) || 'home';

function jump(where) {
    if (route() === where) return paint();
    location.hash = where;
}

function navigateAccount() {
    revision++;
    courses = [];
    logout();
}

function navigation(active) {
    const nav = $('nav');
    const entries = Object.entries(navItems)
        .filter(([key]) => key !== 'templates' || account().teacher)
        .map(([key, text]) =>
            el('a', { href: '#' + key, className: active === key ? 'active' : '' }, icon(key), text)
        );
    const live = courses.filter((course) => !course.archived);
    nav.replaceChildren(...entries);
    if (live.length) {
        nav.append(el('h3', null, '수업 바로가기'));
        const show = live.slice(0, 15);
        if (active.startsWith('course/') && !show.some((c) => active === 'course/' + c.id)) {
            const current = live.find((c) => active === 'course/' + c.id);
            if (current) show.push(current);
        }
        for (const c of show) {
            const key = 'course/' + c.id;
            nav.append(
                el(
                    'a',
                    { href: '#' + key, className: active === key ? 'active' : '' },
                    box('dot ' + tone(c.id)),
                    el('span', { className: 'ellipsis' }, c.title)
                )
            );
        }
        if (live.length > show.length) nav.append(link('모든 수업 보기', '#home', 'hint'));
    }
    const name = account().name || '학교 계정';
    $('account').replaceChildren(
        box('avatar', [...name][0]),
        stack(
            el('strong', { className: 'ellipsis' }, name),
            note(account().teacher ? '교사' : '학생 · 보호자')
        ),
        glyph('logout', '로그아웃', navigateAccount)
    );
}

function header(active, course) {
    navigation(active);
    const trail = course
        ? row(link('내 수업', '#home'), icon('right'), el('strong', { className: 'ellipsis' }, course.title))
        : el('strong', null, navItems[active]);
    const menu = glyph('menu', '메뉴 열기', () => {
        document.body.classList.add('drawer');
        $('side').querySelector('a').focus();
    });
    menu.id = 'menu';
    $('top').replaceChildren(
        box('crumb', menu, trail),
        row(
            glyph('refresh', '새로고침', () => paint(true)),
            account().teacher
                ? button('수업 만들기', () => createCourse(openCreated), 'primary', 'plus')
                : button('수업 참여', () => join(), 'primary', 'plus')
        )
    );
}

async function openCreated(course) {
    notify('수업을 열었어요.');
    // A failed list refresh should offer a read retry, never another course creation.
    courses = [];
    await jump(course?.id ? 'course/' + course.id : 'home');
}

function join() {
    const code = field('초대 코드', { value: joinCode, required: true, autocomplete: 'off' });
    joinCode = '';
    modal(
        '수업 참여',
        stack(note('선생님이 공유한 초대 코드를 입력하세요.'), label('초대 코드', code)),
        async () => {
            const course = await post('join', { code: code.value.trim() });
            await openCreated(course);
        },
        '참여하기'
    );
}

function landing(archived) {
    const list = courses.filter((c) => !!c.archived === archived);
    const search = field('수업 이름 검색', { type: 'search', 'aria-label': '수업 이름 검색' });
    const grid = stack();
    const count = badge(list.length);
    function show() {
        const term = search.value.trim().toLowerCase();
        const matches = list.filter((c) => c.title.toLowerCase().includes(term));
        count.textContent = matches.length;
        grid.replaceChildren(
            paged(
                matches,
                (c) =>
                    el(
                        'a',
                        {
                            className: 'course-card ' + tone(c.id),
                            href: '#course/' + c.id,
                        },
                        box('cover', icon('book'), badge(role[c.role] ?? '참여중')),
                        box(
                            'course-info',
                            title(c.title),
                            note(c.description || (archived ? '보관된 수업' : '수업 열기')),
                            icon('right')
                        )
                    ),
                null,
                undefined,
                'course-grid'
            )
        );
        if (!matches.length)
            grid.replaceChildren(
                empty(
                    list.length
                        ? '검색 결과가 없습니다.'
                        : archived
                          ? '보관된 수업이 없습니다.'
                          : account().teacher
                            ? '첫 수업을 만들어 보세요.'
                            : '초대 코드를 입력해 수업에 참여하세요.'
                )
            );
    }
    search.addEventListener('input', show);
    show();
    return stack(
        bar(row(el('h1', null, archived ? '보관된 수업' : '내 수업'), count), list.length > 0 && search),
        grid
    );
}

function templates(items) {
    return stack(
        el('h1', null, '수업 템플릿'),
        note('공유된 템플릿으로 새 수업을 만드세요.'),
        items.length
            ? paged(
                  items,
                  (item) =>
                      box(
                          'panel',
                          bar(
                              title(item.title),
                              row(
                                  item.own &&
                                      button(
                                          '공유 중단',
                                          () => {
                                              modal(
                                                  '템플릿 공유 중단',
                                                  note(
                                                      '다른 교사가 이 템플릿으로 새 수업을 만들 수 없게 됩니다.'
                                                  ),
                                                  async () => {
                                                      await request('templates/' + item.id, 'DELETE');
                                                      await paint();
                                                  },
                                                  '공유 중단'
                                              );
                                          },
                                          'small danger'
                                      ),
                                  button('이 템플릿 사용', () => {
                                      const name = field('', { value: item.title, required: true });
                                      modal(
                                          '템플릿으로 수업 만들기',
                                          label('새 수업 이름', name),
                                          async () =>
                                              openCreated(
                                                  await post('templates/' + item.id + '/use', {
                                                      title: name.value.trim(),
                                                  })
                                              ),
                                          '수업 만들기'
                                      );
                                  })
                              )
                          ),
                          note(item.description)
                      ),
                  (item) => item.title,
                  '템플릿 이름'
              )
            : empty('공유된 수업 템플릿이 없습니다.')
    );
}

async function agenda(key) {
    const { items } = await request(
        { list: 'todo', calendar: 'calendar', bell: 'notifications', templates: 'templates' }[key]
    );
    if (key === 'templates') return templates(items);
    const names = new Map(courses.map((c) => [c.id, c.title]));
    const feed = stack();
    const panel = stack(el('h1', null, navItems[key]));
    const calendar = key === 'calendar';
    const alerts = key === 'bell';
    const month = field('', {
        type: 'month',
        value: dateInput(new Date()).slice(0, 7),
        'aria-label': '조회 월',
    });
    if (calendar) panel.append(month);
    function render() {
        const data = calendar
            ? items
                  .filter((a) => dateInput(a.dueAt ?? a.publishAt).startsWith(month.value))
                  .sort((a, b) => Date.parse(a.dueAt ?? a.publishAt) - Date.parse(b.dueAt ?? b.publishAt))
            : items;
        feed.replaceChildren();
        if (!data.length)
            feed.append(
                empty(
                    alerts
                        ? '새 알림이 없습니다.'
                        : calendar
                          ? '이번 달에 등록된 일정이 없습니다.'
                          : '남은 할 일이 없습니다.',
                    key
                )
            );
        if (!data.length) return;
        feed.append(
            paged(
                data,
                (a) => {
                    const id = a.activityId ?? a.id;
                    const url = '#course/' + a.courseId + '/activity/' + id;
                    const item = stack(
                        row(
                            badge(names.get(a.courseId) || '수업', tone(a.courseId)),
                            !alerts && kinds[a.kind] && badge(kinds[a.kind]),
                            alerts && !a.read && badge('새 알림', 'good')
                        ),
                        link(a.title || a.body || '수업 활동', url, 'item-title'),
                        note(
                            alerts
                                ? dateTime(a.createdAt)
                                : a.dueAt
                                  ? '마감 ' + dateTime(a.dueAt)
                                  : calendar
                                    ? '공개 ' + dateTime(a.publishAt)
                                    : '기한 없음'
                        )
                    );
                    const read =
                        alerts &&
                        !a.read &&
                        button(
                            '읽음 표시',
                            async () => {
                                await request('notifications/' + id + '/read', 'PUT', {});
                                a.read = true;
                                read.remove();
                                item.querySelector('.badge.good')?.remove();
                            },
                            'small',
                            'check'
                        );
                    return box('panel', bar(item, alerts ? read : result(a)));
                },
                (a) => a.title || a.body || '',
                alerts ? '알림 검색' : '활동 검색'
            )
        );
    }
    month.addEventListener('change', render);
    render();
    panel.append(feed);
    return panel;
}

async function coursePage(id, section, activityId, current) {
    const course = await request('courses/' + id);
    if (!current()) return;
    header('course/' + id, course);
    const guardian = course.role === 'GUARDIAN';
    const tabs = guardian
        ? { grades: '보호자 요약' }
        : {
              feed: '스트림',
              activities: '수업 활동',
              ...(staff(course) ? { members: '구성원' } : {}),
              grades: '성적',
              ...(staff(course) ? { settings: '수업 관리' } : {}),
          };
    const page = guardian
        ? 'grades'
        : Object.hasOwn(tabs, section) || section === 'activity'
          ? section
          : 'feed';
    const nav = el('nav', { className: 'tabs', 'aria-label': '수업 메뉴' });
    for (const [name, text] of Object.entries(tabs)) {
        nav.append(
            link(
                text,
                '#course/' + id + '/' + name,
                (page === 'activity' ? 'activities' : page) === name ? 'active' : ''
            )
        );
    }
    const main = $('main');
    const target = stack(empty('수업을 불러오고 있어요.', 'clock'));
    main.replaceChildren(
        box(
            'hero ' + tone(id),
            row(badge(role[course.role]), course.archived && badge('보관됨')),
            el('h1', null, course.title),
            course.description && el('p', null, course.description)
        ),
        nav,
        target
    );
    const ctx = { course, courses, reload: paint, openCreated, jump, current };
    const render = { members: membersView, grades: gradeView, settings: settingsView };
    try {
        const view =
            page === 'activity' && Number.isSafeInteger(activityId)
                ? await detail(ctx, activityId)
                : page in tabs && Object.hasOwn(render, page)
                  ? await render[page](ctx)
                  : await activityList(ctx, page);
        if (current()) target.replaceChildren(view);
    } catch (error) {
        if (current() && error.name !== 'AbortError') target.replaceChildren(retry(error));
    }
}

function retry(error) {
    return box(
        'panel',
        stack(
            note(error instanceof TypeError ? '서버 연결을 확인해 주세요.' : error.message),
            row(
                button('다시 시도', () => paint(true), '', 'refresh'),
                link('내 수업', '#home')
            )
        )
    );
}

// Never let the previous tab, replaced session or slower route overwrite the current screen.
async function paint(refresh = false) {
    if (!account()) return;
    const active = account(),
        currentRevision = ++revision;
    const current = () => account() === active && revision === currentRevision;
    const [key, id, section, activityId] = route().split('/');
    const main = $('main');
    document.body.classList.remove('drawer');
    if (!document.querySelector('dialog[open]')) main.focus({ preventScroll: true });
    main.replaceChildren(empty('불러오는 중…', 'clock'));
    try {
        if (refresh || !courses.length || ['home', 'archive'].includes(key)) {
            const response = await request('courses');
            if (!current()) return;
            courses = response.items;
        }
        if (key === 'course' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id))) {
            await coursePage(Number(id), section, Number(activityId), current);
            return;
        }
        const activeKey =
            Object.hasOwn(navItems, key) && (key !== 'templates' || active.teacher) ? key : 'home';
        header(activeKey);
        const view = ['home', 'archive'].includes(activeKey)
            ? landing(activeKey === 'archive')
            : await agenda(activeKey);
        if (current()) main.replaceChildren(view);
    } catch (error) {
        if (current()) main.replaceChildren(retry(error));
    }
}

function handleRoute() {
    if (route().startsWith('join=')) {
        joinCode = new URLSearchParams(location.hash.slice(1)).get('join') || '';
        history.replaceState(null, '', '#home');
    }
    if (!account()) return;
    for (const d of document.querySelectorAll('dialog[open]')) d.close();
    window.scrollTo(0, 0);
    void paint();
    if (joinCode && !account().teacher) join();
}

$('veil').onclick = () => document.body.classList.remove('drawer');
$('nav').onclick = $('side').querySelector('.brand').onclick = () => document.body.classList.remove('drawer');
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') document.body.classList.remove('drawer');
});
document.querySelector('.skip').onclick = (event) => {
    event.preventDefault();
    $('main').focus();
};
addEventListener('hashchange', handleRoute);
addEventListener('pageshow', (event) => {
    if (event.persisted) navigateAccount();
});
handleRoute();
startSession((continuing) => {
    if (!continuing) handleRoute();
    else if (!$('main').querySelector('form, textarea, dialog') && !document.querySelector('dialog[open]'))
        void paint(true);
});
