# SClassroom

학교 계정으로 수업을 개설하고 과제와 성적을 관리하는 독립 Java 서비스입니다. SBackEnd가 인증과 학교 명단을 담당하고, SClassroom은 별도 PostgreSQL에 수업·과제·제출 이력·성적을 저장합니다. 코딩 시험을 사용할 때만 SOJ를 연결합니다.

[실행](#실행) · [화면](#화면) · [REST 계약](#rest-계약) · [성적과 SOJ](#성적과-soj) · [외부 학습 도구](#외부-학습-도구) · [운영과 제한](#운영과-제한) · [검증](#검증)

## 실행

1. JDK 25와 PostgreSQL을 준비합니다. 클래스룸 전용 DB와 계정을 만들고 첫 실행 시 Flyway가 [스키마](src/main/resources/db/migration)를 적용할 수 있게 합니다.
2. 코어에 서비스 코드 `scl`을 등록·활성화하고 `ports.report`, `groups.self`, `groups.teach` 범위의 서비스 계정을 발급합니다. 교사에게 `school.groups.teach` 권한과 담당 그룹을 지정하고, 서비스에도 해당 명단을 공유합니다.
3. 아래 환경변수를 실행 셸 또는 런타임의 비밀 설정에 주입합니다. **프로젝트의 `.env`는 자동으로 읽지 않습니다.**

| 환경변수 | 용도 |
| --- | --- |
| `SPRING_DATASOURCE_URL` | 필수. 예시 `jdbc:postgresql://127.0.0.1:5432/scl` |
| `SPRING_DATASOURCE_USERNAME`, `SPRING_DATASOURCE_PASSWORD` | 필수. 클래스룸 전용 DB 계정 |
| `SBE_SERVICE_ID`, `SBE_SERVICE_TOKEN` | 필수. 코어에 등록된 클래스룸 서비스의 숫자 ID와 서비스 계정 토큰 |
| `SBE_API_URL` | 기본 `https://127.0.0.1:8080/api/sbe` |
| `SERVER_ADDRESS`, `SERVER_PORT` | 기본 `127.0.0.1`, `8083` |
| `SBE_ALLOW_LOOPBACK_HTTP` | 기본 `false`. 로컬 개발에서만 `true`로 설정하고 루프백 IP 주소에 HTTP 사용 |
| `SCL_SOJ_SERVICE_ID`, `SCL_SOJ_URL` | 선택. 코어에 등록된 SOJ 숫자 ID와 서버 간 통신 주소. ID가 양수면 주소도 필수 |
| `SCL_SOJ_PUBLIC_URL` | 선택. 브라우저용 SOJ 기본 주소. `/api/soj/exams.html` 링크 생성에 사용 |

`SClassroom/`에서 실행하고 [클래스룸](http://127.0.0.1:8083/api/scl/)에 접속합니다. 기본 빌드는 형제 경로의 `../SBackEnd/sbe-spring-boot-starter`를 사용합니다.

```sh
./gradlew bootRun
```

별도 체크아웃에서는 스타터 `com.mirukusora26.sbe:sbe-spring-boot-starter:0.3.0`을 제공하는 Maven 저장소 URL을 지정합니다.

```sh
./gradlew -PsbeStarterRepository="$STARTER_REPOSITORY_URL" bootRun
```

## 화면

- **교사**는 수업 만들기에서 학교 그룹과 개별 학생을 합치고 제외 대상을 선택합니다. 구성원 탭에서 초대 코드·소그룹·공동 교사를 관리합니다. 수업 관리에서 주제, 평가 기간, 가중치와 글쓰기 정책을 정합니다.
- **학생**은 배정된 수업을 열거나 초대 코드로 참여합니다. 스트림에서 소식을 확인하고 수업 활동에서 임시 저장, 제출, 회수, 재제출, 반환된 평가 확인이 가능합니다.
- **보호자**는 학생·보호자 로그인으로 연결된 학생의 수업별 성적 요약만 봅니다. 학생 명단, 제출물, 교사 피드백과 SOJ 성적은 제공하지 않습니다.
- 할 일, 월별 일정과 알림은 여러 수업을 모아 보여 줍니다. 화면 시각은 한국 시간입니다. 보관한 수업은 별도 메뉴에 남습니다.

## REST 계약

기본 경로는 `/api/scl`입니다. 본문은 JSON이며 목록은 `{items:[...]}`입니다. 아래 `?`는 선택 입력을 뜻합니다. ID·버전·횟수는 정수, 점수는 소수 둘째 자리까지의 숫자, 참·거짓은 JSON 불리언, 시각은 ISO 8601 UTC 문자열, 날짜는 `YYYY-MM-DD`입니다. 경로의 `cid`, `aid`, `fid`, `tid`는 각각 수업·활동·파일·템플릿 ID입니다.

### 세션과 학교 명단

| 메서드와 경로 | 요청 | 응답 |
| --- | --- | --- |
| `POST /session` | `{loginId,password,teacher?}` | `{userId,name,teacher,token,logoutKey,examToken?}` |
| `POST /session/refresh` | `{logoutKey}` | 같은 계정의 새 위임 토큰을 담은 세션 |
| `POST /logout` | `{logoutKey}` | `{ok:true}` |
| `POST /directory/groups/search` | 교사. `{query?,kind?,afterId?,limit?}` | `{items:[{groupId,name,kind}],nextAfterId?}` |
| `POST /directory/users/search` | 교사. `{query?,afterId?,limit?}` | `{items:[{userId,name}],nextAfterId?}` |

세션 발급·갱신·로그아웃 외의 요청에는 `Authorization: Bearer <token>`을 보냅니다. 교사는 추가로 `X-Teaching: true`, SOJ 위임을 받은 경우 `X-Exam-Token: <examToken>`을 보냅니다. 코어에서 직접 발급한 사용자 위임도 사용할 수 있습니다. 각 토큰의 대상 서비스는 각각 `scl`과 SOJ이며 학생·보호자는 `groups.self`, 교사는 `groups.teach`를 사용합니다. 서버의 서비스 계정 토큰은 브라우저에 전달하지 않습니다.

### 수업과 구성원

수업 요약은 `{id,title,description,archived,posting,revision,role}`입니다. 역할은 `OWNER`, `TEACHER`, `STUDENT`, `GUARDIAN` 중 하나입니다.

| 메서드와 경로 | 요청 | 응답 |
| --- | --- | --- |
| `GET /courses` | 없음 | 내 수업 요약 목록 |
| `POST /courses` | 교사. `{title,description?,groupIds?,userIds?,excludeUserIds?,mode?}` | 수업 요약 |
| `GET /courses/{cid}` | 없음 | 요약과 `members,groups,topics,periods,weights`. 교사에게는 `guardians`도 포함. 보호자는 요약만 |
| `POST /courses/{cid}/manage` | `{action,revision?,...}` | `{id,revision}`. 복사는 새 수업 요약, 템플릿 생성은 `{id}` |
| `POST /courses/{cid}/invites` | 교사. `{hours?}`, 기본 24시간, 최대 168시간 | `{code}`. 새 코드 발급 시 기존 코드 만료 |
| `POST /join` | 학생. `{code}` | `{id,title}`. 초대 링크는 `/api/scl/#join=<code>` |
| `GET /templates` | 교사 | 공유 템플릿 `{id,title,own}` 목록 |
| `POST /templates/{tid}/use` | 교사. `{title?}` | 새 수업 요약 |
| `DELETE /templates/{tid}` | 템플릿 소유자 | 공유 중단. 응답 본문 없음 |

개설 시 `groupIds`는 학교 그룹 ID 배열이며 `userIds`, `excludeUserIds`는 사용자 ID 배열입니다. `mode`는 기본 `SNAPSHOT`으로 현재 명단을 고정하거나 `SYNC`로 그룹 변동을 반영합니다. 개별 추가와 제외도 코어가 허용한 범위에서만 처리합니다.

| 관리 동작 | 추가 입력과 효과 |
| --- | --- |
| `SETTINGS` | `title?`, `description?`, `posting?`은 `TEACHERS` 또는 `ALL`. `weights?`는 분류별 숫자 비중의 합이 100인 객체 또는 빈 객체 |
| `ADD_STUDENT`, `ADD_TEACHER`, `REMOVE`, `TRANSFER` | `userId`. 소유권은 기존 공동 교사에게 이전하며 이전 소유자는 관리 권한을 잃음 |
| `GUARDIAN`, `REVOKE_GUARDIAN` | 보호자 `userId`, 학생 `studentId`. 연결에는 유효한 학교 증빙 필요 |
| `GROUP`, `TOPIC`, `PERIOD` | `name`. 그룹은 `userIds`, 평가 기간은 `startDate,endDate` 추가 |
| `COPY`, `TEMPLATE` | `title?`. 본인이 수업 전체에 배포한 일반 활동 복제. 파일, 개별 배정, 시험, 학생 제출·성적은 제외 |
| `ARCHIVE`, `RESTORE` | 추가 입력 없음. 초대 코드 폐기 |

명단 조회 때마다 원래 교사와 현재 교사, 서비스에 부여된 공유 범위를 검사합니다. 소유권을 이전한 후에도 새 소유자에게 원본 그룹과 개별 지정 근거 그룹에 대한 별도 승인이 필요합니다. 공동 교사는 `GROUP`, `TOPIC`, `PERIOD`, `COPY`를 사용할 수 있습니다. 나머지 관리 동작은 소유자 전용입니다. 보관 중에는 복원·복사·구성원 제외·보호자 연결 해제만 가능합니다.

### 활동과 제출

| 메서드와 경로 | 요청 | 응답 |
| --- | --- | --- |
| `GET /courses/{cid}/activities` | 없음 | 접근 가능한 활동 목록 |
| `POST /courses/{cid}/activities` | 아래 활동 입력 | 생성한 활동 목록 |
| `GET /activities/{aid}` | 없음 | 활동과 `comments,files,submissions` 배열. 시험에는 `examUrl` 포함 가능 |
| `POST /activities/{aid}/publish` | 교사. `{}` | 공개한 초안. 시험은 SOJ 시작 시각 유지 |
| `POST /activities/{aid}/reuse` | 작성 교사. `{courseIds?,title?}` | 재사용한 초안 목록. 시험 제외 |
| `POST /activities/{aid}/comments` | `{body}` | `{id}`. 게시된 활동에서 글쓰기 정책 적용 |
| `POST /files` | `{name,data}`. 파일명과 Base64 원문 | `{id,name}` |
| `GET /files/{fid}` | 없음 | 권한 확인 후 바이너리 다운로드 |
| `POST /activities/{aid}/submit` | 학생. `{action,version?,body?,answers?,fileIds?}` | `{userId,version,status,score,late}` |
| `POST /activities/{aid}/return` | 교사. `{userId,version,score?,feedback?,marks?}` | 반환한 제출 상태와 새 버전 |
| `GET /activities/{aid}/history?userId=…` | 학생 본인 또는 담당 교사 | 제출 이력 최신순. 교사에게 학생 초안 비공개 |
| `POST /activities/{aid}/sync` | 시험 작성 교사. `{}` | `{revision,changed,published}` |

활동 입력은 `kind,title`이 필수입니다. 유형은 `ANNOUNCEMENT`, `MATERIAL`, `ASSIGNMENT`, `QUIZ`, `QUESTION`, `PRACTICE`, `EXAM`입니다. 개별 배정 활동을 재사용할 때는 같은 수업에 남아 있는 원래 대상만 유지합니다. 학생 글쓰기는 정책이 `ALL`인 경우 전체 공개 `ANNOUNCEMENT`만 허용합니다.

- 선택 필드는 `body,topicId,periodId,category,points,publishAt,dueAt,draft,links,fileIds,perStudentCopy`입니다. 링크는 HTTPS 주소 배열, 첨부는 본인 파일 ID 최대 8개, 파일당 1바이트~2MiB입니다. 개별 사본은 첫 열람 때 생성됩니다. 내려받아 작성한 뒤 새 파일로 업로드합니다.
- `userIds`와 `groupIds`는 학생과 **수업 안의 소그룹** ID 배열입니다. 둘 다 비우면 전원에게 배정합니다. 지정한 대상이 비어 있으면 요청이 거절됩니다. `courseIds`로 최대 20개 수업을 추가할 수 있습니다. 개별 배정과 시험은 한 수업에만 게시합니다.
- 퀴즈·연습은 `questions:[{prompt,choices,answer}]`로 입력합니다. 정답과 학생 `answers`는 0부터 시작하는 선택지 번호입니다. 과제·질문의 `rubric:[{label,points}]`은 배점 합이 총점과 같아야 합니다. 반환 시 `marks`는 같은 순서의 항목별 점수 배열입니다.
- 응답은 활동 입력에 `id,courseId,revision,state`를 더합니다. 공개 상태는 `DRAFT`, `SCHEDULED`, `PUBLISHED`입니다. 학생에게는 정답과 배정 명단을 숨깁니다.
- 제출 동작은 `SAVE`, `SUBMIT`, `WITHDRAW`입니다. 제출 상태는 `MISSING`, `DRAFT`, `SUBMITTED`, `WITHDRAWN`, `RETURNED`로 구분합니다. 회수·반환 후 재제출 가능하며 마감 후에는 `late`가 표시됩니다. 평가·반환은 현재 제출 버전에만 적용됩니다.

## 성적과 SOJ

| 메서드와 경로 | 응답 |
| --- | --- |
| `GET /courses/{cid}/grades` | `{userId,name,average,submitted,missing,late,grades}` 목록. `grades`에는 활동별 ID·제목·분류·점수·만점·상태·지각·피드백 포함 |
| `GET /courses/{cid}/grades.csv` | 담당 교사용 UTF-8 CSV. 두 성적 경로 모두 `periodId` 쿼리로 평가 기간 선택 가능 |
| `GET /todo` | 미완료 활동 목록 |
| `GET /calendar` | 마감 또는 예약 게시 일정이 있는 활동 목록 |
| `GET /notifications` | `{id,activityId,courseId,body,createdAt,read}` 목록 |
| `PUT /notifications/{aid}/read` | 읽음 처리 후 `{read:true}` |

과제와 질문은 교사가 클래스룸에서 평가하고 퀴즈·연습은 제출 즉시 자동 채점합니다. 연습은 평균에서 제외합니다. 각 분류의 득점 합을 만점 합으로 나눈 뒤 가중치를 적용하며 미평가 분류는 분모에서 제외합니다.

SOJ 시험은 `kind=EXAM`과 `examId`로 연결합니다. SOJ 서비스 계정에도 `groups.self`, `groups.teach` 범위가 필요합니다. 작성 교사와 확정 응시 명단이 일치해야 하며 시작·종료 시각과 총점은 SOJ에서 가져옵니다. 응시와 채점은 SOJ에서 진행합니다. 교사가 `sync`로 결과를 가져온 뒤 학생 조회 때마다 SOJ에서 공개 상태와 버전을 재확인합니다. 재채점·비공개 전환·조회 실패 등으로 확인되지 않은 점수는 숨기고 성적표에 `UNPUBLISHED`로 표시합니다.

## 외부 학습 도구

교사와 학생은 활동 상세에서 학교가 연결한 도구를 엽니다. 보관·초안·시험·보호자 화면에는 표시되지 않습니다. 실제 학교 계정과 공급자별 서버는 별도로 준비해야 합니다. 저장소에 포함된 검증용 서버는 고정된 응답만 돌려줍니다.

- `GET /activities/{aid}/tools`는 본인에게 허용된 `{key,kind,label}` 목록을 반환합니다. 미설정이면 빈 목록입니다.
- `POST /activities/{aid}/tools/{key}`는 아래 입력을 받습니다. 서버가 수강 여부, 역할, 공개 시각과 제출 버전을 다시 확인한 뒤 지정된 연동 서버에 JSON을 전송합니다.
- `key`와 `kind`는 아래 대문자 값입니다. 도구마다 `SCL_TOOL_<key>_URL`에 HTTPS POST 주소를, `SCL_TOOL_<key>_TOKEN`에 해당 서버용 Bearer 토큰을 설정합니다. 링크를 돌려주는 도구는 `SCL_TOOL_<key>_ORIGIN`에 허용할 HTTPS 출처를 지정합니다. 예를 들어 `SCL_TOOL_DOCUMENT_ORIGIN=https://documents.example.org`입니다.

| 도구 | 브라우저 입력 | 연동 서버에 보내는 필드 |
| --- | --- | --- |
| `DOCUMENT`, `MEETING` | `{}` | `kind,courseId,activityId,role` |
| `AI` | `{prompt}` | `kind,prompt`만 전송. 최대 2,000자 |
| `ORIGINALITY` | 교사 확인 후 `{userId,version}` | `kind,submission`. 제출 또는 반환한 텍스트 본문만 전송 |
| `SIS` | 교사 확인 후 `{userId,version}` | `kind,courseId,activityId,userId,version,score,maxPoints`. 반환한 점수만 전송 |

연동 서버는 `200`과 `{text?:String,url?:String}`을 반환합니다. 텍스트나 URL 중 하나 이상이 필요합니다. 허용한 출처의 HTTPS 링크만 사용자에게 보여 줍니다. 서버 간 리다이렉트는 따르지 않습니다. 외부 도구가 자체 로그인과 접근 제어를 담당합니다. 응답은 최대 64KiB, 시간 제한은 8초입니다. 학사 전송은 같은 버전의 성공 기록이 있으면 건너뜁니다. 응답 유실과 재시도를 처리하려면 상대 서버에서도 `Idempotency-Key`를 중복 제거해야 합니다.

## 운영과 제한

- **보호자 증빙**은 학교 운영자가 별도 권한으로 `verified_guardians(student_id,user_id,name,valid_until)`에 등록·갱신·철회합니다. 교사는 검증된 관계를 수업에 연결합니다. 증빙 등록용 웹 API는 없습니다.
- 화면은 토큰을 메모리에만 둡니다. 서버 로그인 키는 인스턴스 메모리에서 최대 1시간 유지됩니다. 서버 재시작과 새로고침 시 재로그인이 필요할 수 있습니다. 여러 인스턴스에서 로그인 키를 공유하지 않습니다.
- 일반 오류 본문은 `{message}`입니다. 화면은 401에서 위임을 한 번 갱신하고, 실패하면 같은 계정으로 재로그인해 작성 중인 내용을 복구합니다. 403은 권한, 404는 접근 가능한 대상, 409는 최신 버전·상태, 413은 요청 크기를 확인합니다.
- 운영에서는 HTTPS를 적용하고 계정 토큰·로그인 키·초대 링크를 로그나 공유 저장소에 남기지 않습니다. 제출 이력과 첨부 원문이 DB에 남으므로 학교의 보존·파기·백업 정책을 적용합니다.
- 브라우저 공동 편집, 외부 드라이브 동기화, 메일·푸시 발송과 코드 실행기는 포함하지 않습니다. 문서·화상·독창성·AI·학사 도구는 학교가 지정한 연동 서버를 통해서만 사용할 수 있습니다.

## 검증

PR을 열거나 갱신할 때와 `main`에 푸시할 때 GitHub Actions가 Java 테스트, 실행 JAR 빌드, OSV 의존성 검사와 Chromium 화면 테스트를 실행합니다. 여러 서비스가 필요한 통합 검증은 별도로 실행합니다.

`SClassroom/`에서 필요한 검증을 선택합니다. 테스트에는 실제 외부 서비스 계정이나 운영 자격증명을 사용하지 않습니다.

```sh
./gradlew test
node scripts/test_ui.cjs
python3 scripts/learning.py --offline --samples 40
```

- 화면 검증은 Node.js에서 불러올 수 있는 Playwright와 Chromium이 필요하며 모의 API로 실행합니다. 통합 검증에 `--browser`를 붙이면 실제 테스트용 SClassroom 서버에 연결해 교사와 학생의 로그인·수업·성적부 화면도 검사합니다.
- 통합 검증은 형제 경로에 `SBackEnd`, `SLBE`, `SOJ`를 두고 Docker Compose를 사용합니다. 임시 DB와 모의 채점기를 사용하고 종료 시 해당 테스트 환경의 볼륨을 정리합니다. `compose.test.yaml`과 `scripts/e2e.py`는 이 검증 환경에서 사용합니다.
- `--offline`은 Gradle 캐시와 `../SBackEnd/sbe-spring-boot-starter/build/distributions/sbe-starter-0.3.0.zip`을 사용합니다. ZIP이 다른 경로에 있으면 `--starter <경로>`로 지정합니다. Docker 이미지가 로컬에 없으면 별도 다운로드가 필요할 수 있습니다.

### 성능 확인

격리한 PostgreSQL 18.7과 JDK 25에서 80명씩인 두 그룹을 겹치게 구성했습니다. 중복 제거 후 학생 100명, 과제 60개, 과제당 학생별 제출 버전 3개로 총 18,000행입니다. 같은 DB에서 두 클래스룸 빌드를 번갈아 비교할 수 있도록 응답을 정렬한 JSON의 해시, 처리 시간과 `pg_stat_statements`의 클래스룸 쿼리 수를 기록했습니다. 각 빌드는 동시 요청 4개, 12건 예열 후 경로별 60건씩 3회 실행했습니다. 표는 3회 p50과 p95의 중앙값이며 단위는 ms입니다.

| 경로 | 이전 p50 / p95 | 변경 후 p50 / p95 | 요청당 로컬 SELECT |
| --- | ---: | ---: | ---: |
| 학생 수업 홈 | 15.41 / 28.92 | 11.01 / 19.33 | 1 → 1 |
| 교사 수업 명단 | 28.33 / 59.13 | 11.91 / 14.10 | 5 → 5 |
| 학생 과제 목록 | 48.50 / 120.94 | 12.69 / 19.45 | 62 → 3 |
| 교사 성적부 | 78.09 / 107.70 | 55.12 / 77.08 | 63 → 4 |

네 경로에서 1,440건 모두 성공했고 응답 내용도 일치했습니다. 초기 구현은 과제마다 최신 제출을 조회했습니다. 현재는 필요한 과제와 학생의 최신 버전을 한 쿼리로 읽고, 피드백이 있는 행만 추가로 연결합니다. `EXPLAIN ANALYZE`에서 18,000행을 정렬하던 조회가 `attempt_grade` 인덱스만 읽는 방식으로 바뀌었습니다. 홈과 명단의 쿼리 수는 그대로입니다. 캐시와 다른 프로세스의 부하에 따라 지연 시간이 달라지므로 수치 전체를 코드 변경의 효과로 해석하지 않습니다.

동일한 SOJ 채점 버전을 반복 동기화하는 시험은 동시 요청 4개, 10건 예열 후 40건씩 3회 실행했습니다. 바뀌지 않은 버전에서 행 잠금과 중복 INSERT를 생략해 요청당 로컬 SELECT와 INSERT 합계가 5회에서 3회로, p50과 p95의 중앙값은 30.66 / 62.19ms에서 27.27 / 44.37ms로 줄었습니다. 중복 반영과 요청 실패는 양쪽 모두 0건입니다.

`scripts/learning.py`는 현재 구현을 두 차례 측정하고 응답 해시와 과제·성적부의 쿼리 상한을 검사합니다. 초기 구현이나 측정용 자격증명을 배포물에 포함하지 않습니다. 자동 채점 통합 테스트는 제출 코드를 실행하지 않고 모의 워커로 채점 프로토콜과 점수 변경을 재현합니다.
