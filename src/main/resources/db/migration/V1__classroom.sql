-- 학교 디렉터리 사용자와 선택은 외부 식별자로만 참조한다.
CREATE TABLE courses (
  id bigserial PRIMARY KEY, owner_id bigint NOT NULL, title text NOT NULL, description text NOT NULL,
  selection_id text, posting text NOT NULL DEFAULT 'TEACHERS' CHECK (posting IN ('TEACHERS','ALL')),
  weights jsonb NOT NULL DEFAULT '{}', revision bigint NOT NULL DEFAULT 1, archived boolean NOT NULL DEFAULT false
);
CREATE TABLE participants (
  course_id bigint NOT NULL REFERENCES courses, user_id bigint NOT NULL, name text NOT NULL,
  role text NOT NULL CHECK (role IN ('TEACHER','STUDENT','EXCLUDED')),
  PRIMARY KEY(course_id,user_id)
);
CREATE TABLE guardians (
  course_id bigint NOT NULL REFERENCES courses, student_id bigint NOT NULL, user_id bigint NOT NULL, name text NOT NULL,
  PRIMARY KEY(course_id,student_id,user_id), CHECK(student_id<>user_id)
);
CREATE TABLE invites (
  digest bytea PRIMARY KEY, course_id bigint NOT NULL REFERENCES courses, expires_at timestamptz NOT NULL
);
CREATE TABLE sections (
  id bigserial PRIMARY KEY, course_id bigint NOT NULL REFERENCES courses,
  kind text NOT NULL CHECK (kind IN ('TOPIC','GROUP','PERIOD')), name text NOT NULL,
  user_ids bigint[] NOT NULL DEFAULT '{}', start_date date, end_date date,
  CHECK (kind<>'PERIOD' OR (start_date IS NOT NULL AND end_date>=start_date))
);
CREATE TABLE materials (
  id bigserial PRIMARY KEY, owner_id bigint NOT NULL, name text NOT NULL, data bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), CHECK(octet_length(data) BETWEEN 1 AND 2097152)
);
CREATE TABLE activities (
  id bigserial PRIMARY KEY, course_id bigint NOT NULL REFERENCES courses, author_id bigint NOT NULL,
  kind text NOT NULL CHECK(kind IN ('ANNOUNCEMENT','MATERIAL','ASSIGNMENT','QUIZ','QUESTION','PRACTICE','EXAM')),
  title text NOT NULL, content jsonb NOT NULL, draft boolean NOT NULL, publish_at timestamptz NOT NULL,
  due_at timestamptz, points numeric(10,2) NOT NULL CHECK(points BETWEEN 0 AND 100000),
  audience bigint[] NOT NULL DEFAULT '{}', exam_id bigint, revision bigint NOT NULL DEFAULT 1,
  CHECK ((kind='EXAM')=(exam_id IS NOT NULL)), CHECK (due_at IS NULL OR due_at>publish_at)
);
CREATE UNIQUE INDEX exam_once ON activities(course_id,exam_id) WHERE exam_id IS NOT NULL;
CREATE TABLE comments (
  id bigserial PRIMARY KEY, activity_id bigint NOT NULL REFERENCES activities, user_id bigint NOT NULL,
  body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
-- 1행 = 제출/회수/반환 1회. 재제출해도 이전 평가와 개별 피드백은 보존된다.
CREATE TABLE attempts (
  activity_id bigint NOT NULL REFERENCES activities, user_id bigint NOT NULL, version bigint NOT NULL,
  status text NOT NULL CHECK(status IN ('DRAFT','SUBMITTED','WITHDRAWN','RETURNED')),
  body text NOT NULL, answers jsonb NOT NULL, files jsonb NOT NULL, marks jsonb NOT NULL DEFAULT '[]',
  feedback text, score numeric(10,2), submitted_at timestamptz, late boolean NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(), actor_id bigint NOT NULL,
  PRIMARY KEY(activity_id,user_id,version)
);
CREATE TABLE activity_files (
  activity_id bigint NOT NULL REFERENCES activities, file_id bigint NOT NULL REFERENCES materials,
  PRIMARY KEY(activity_id,file_id)
);
-- 공유 원본은 불변이며 학생 사본은 자신의 버전 관리된 작업으로만 수정한다.
CREATE TABLE student_copies (
  activity_id bigint NOT NULL REFERENCES activities, user_id bigint NOT NULL, file_id bigint NOT NULL REFERENCES materials,
  copy_id bigint NOT NULL UNIQUE REFERENCES materials,
  PRIMARY KEY(activity_id,user_id,file_id)
);
CREATE TABLE exam_imports (
  activity_id bigint NOT NULL REFERENCES activities, revision bigint NOT NULL, published boolean NOT NULL,
  results jsonb NOT NULL, imported_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(activity_id,revision)
);
CREATE TABLE templates (
  id bigserial PRIMARY KEY, owner_id bigint NOT NULL, title text NOT NULL, description text NOT NULL,
  lessons jsonb NOT NULL, active boolean NOT NULL DEFAULT true
);
CREATE TABLE read_receipts (
  user_id bigint NOT NULL, activity_id bigint NOT NULL REFERENCES activities, read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,activity_id)
);
CREATE TABLE changes (
  id bigserial PRIMARY KEY, kind text NOT NULL, action text NOT NULL, previous jsonb, changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION remember_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO changes(kind,action,previous) VALUES(TG_TABLE_NAME,TG_OP,to_jsonb(OLD));
  RETURN NULL;
END $$;
DO $$ DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['courses','participants','guardians','activities','templates','sections']
  LOOP EXECUTE format('CREATE TRIGGER prior AFTER UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION remember_change()',tab); END LOOP;
END $$;
CREATE INDEX activity_course_time ON activities(course_id,publish_at DESC,id DESC);
CREATE INDEX participation_by_user ON participants(user_id,course_id);
CREATE INDEX guardian_by_user ON guardians(user_id,course_id);
CREATE INDEX section_by_course ON sections(course_id);
CREATE INDEX comment_by_activity ON comments(activity_id,id);
CREATE INDEX file_to_activity ON activity_files(file_id,activity_id);
-- 보호자 증빙은 학교가 검증한 뒤 별도 운영 계정으로만 등록한다. 수업 교사는 이 관계를 만들 수 없다.
CREATE TABLE verified_guardians (
  student_id bigint NOT NULL, user_id bigint NOT NULL, name text NOT NULL, valid_until timestamptz NOT NULL,
  PRIMARY KEY(student_id,user_id), CHECK(student_id <> user_id)
);
ALTER TABLE activities ADD COLUMN all_students boolean NOT NULL DEFAULT false,
  ADD CHECK ((all_students AND cardinality(audience)=0) OR (NOT all_students AND cardinality(audience)>0));
CREATE TABLE submission_files (
  activity_id bigint NOT NULL, user_id bigint NOT NULL, version bigint NOT NULL, file_id bigint NOT NULL REFERENCES materials,
  PRIMARY KEY(activity_id,user_id,version,file_id),
  FOREIGN KEY(activity_id,user_id,version) REFERENCES attempts
);
CREATE INDEX file_to_submission ON submission_files(file_id);
-- 부교사 및 수동으로 추가한 사용자도 코어의 원본 공유에 종속된다. 초대 코드 가입은 별도 경로다.
ALTER TABLE participants ADD COLUMN selection_id text;
CREATE UNIQUE INDEX course_selection ON courses(selection_id) WHERE selection_id IS NOT NULL;
