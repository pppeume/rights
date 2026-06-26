# rights · 근태 컴플라이언스 플랫폼 (MVP-1)

출퇴근 데이터를 수집하고, 근태 정합성을 검증하며, **주 52시간 / 휴게 / 미승인 연장근로**
등 근로기준 위반 **위험 후보**를 탐지해 관리자에게 보여주는 웹 서비스입니다.

> ⚠️ 이 시스템의 탐지 결과는 **“위반 확정”이 아니라 “위험 후보 / 검토 필요”** 입니다.
> 최종 판단은 담당자 확인·승인 절차를 따릅니다.

## 구현 범위 (MVP-1)

전체 로드맵 중 1차 우선순위를 구현했습니다.

| 축 | 구현 내용 |
|---|---|
| 출퇴근 수집 | 동적 QR(유효시간·일회성으로 캡처 재사용 방지), 모바일 체크인/아웃, GPS·기기 ID 검증 |
| 기준정보 | 직원·부서·현장·관리자·근무제도·교대조·스케줄·휴가, 현장 좌표/QR 반경/단말기 매핑, 근로기준(법정·연장·휴게·야간) |
| 정합성 검증 | 출근/퇴근 누락, 중복 인증, 시간 역전, 스케줄 외 출근, 휴가일 출입, 위치 불일치 / 원본·수정 분리 |
| 룰 엔진 | 일 8h 초과, 주 40/52h 근접·초과, 4h/8h 휴게 미확인, 미승인 연장·야간·휴일근로 후보 |
| 관리자 화면 | 오늘의 위험, 52h 근접자, 휴게 미확인, 미승인 연장 현황 + 조치 워크플로우 |
| 직원 모바일 | QR 출퇴근, 이의제기 |
| 보안/감사 | 역할 구분, 조회·다운로드·분석 감사 로그 |

2차(출입단말 연동·근태수정 이상·급여 점검)와 3차(AI 이상탐지·리스크 스코어·증빙 패키지)의
데이터 모델 골격(`access_logs`, `attendance_corrections`, `anomalies.category='ai'` 등)도 미리 마련해 두었습니다.

## 빠른 시작

```bash
npm install      # better-sqlite3, express, qrcode
npm run seed     # 데모 기준정보 + 출퇴근 이벤트 + 분석 결과 생성
npm start        # http://localhost:3000
npm test         # 룰 엔진 / 정합성 / QR 단위 테스트 (node --test)
```

화면:
- `/index.html` — 관리자 대시보드
- `/kiosk.html` — 현장 동적 QR 키오스크(30초마다 갱신)
- `/mobile.html` — 직원 모바일 출퇴근 / 이의제기

데모 시나리오:
- **이근로(E001)** 정상 근무 / **박야근(E002)** 장시간 → 주 52시간 초과 ·
  미승인 연장 / **최현장(E003)** 퇴근 누락·위치 이탈·스케줄 외 출근.

## 웹으로 접속하기 (공개 URL)

로컬이 아니라 **브라우저 공개 URL**이 필요하면 아래 중 하나를 사용하세요.

### A. GitHub Codespaces — 계정만 있으면 즉시 (추천)
1. GitHub에서 이 리포 → **Code ▸ Codespaces ▸ Create codespace**
2. 컨테이너가 자동으로 `npm install && npm run seed` 후 서버 기동
3. 3000 포트가 **공개 URL**로 자동 포워딩됩니다 → 미리보기 창의 주소로 접속
   (포트 패널에서 Visibility를 Public으로 두면 외부 공유 가능)

### B. Render — 영구 공개 URL
1. https://render.com → **New ▸ Blueprint** → 이 리포 선택
2. `render.yaml` 자동 인식 → 배포되면 `https://rights-attendance.onrender.com` 형태의 URL 발급

### C. Docker — 직접 호스팅
```bash
docker build -t rights-attendance .
docker run -p 3000:3000 rights-attendance   # http://localhost:3000
```

> 이 Claude 세션 컨테이너 자체에는 외부 인그레스가 없어 공개 URL을 만들 수 없습니다.
> 위 A/B/C 중 하나로 호스팅해야 브라우저로 접속됩니다.

## 아키텍처

```
src/
  db.js         SQLite 스키마/마이그레이션
  geo.js        Haversine 거리(위치 검증)        ← 단위 테스트
  time.js       주차·야간·근로시간 계산           ← 단위 테스트
  qr.js         동적 QR 발급/검증/일회성 소비       ← 단위 테스트
  integrity.js  근태 정합성 검증(순수 함수)        ← 단위 테스트
  rules.js      룰 엔진: 일/주/휴게/야간/휴일       ← 단위 테스트
  analysis.js   DB ↔ 순수 함수 연결, anomaly upsert
  server.js     Express REST API + 정적 프론트엔드
  seed.js       데모 데이터
public/         대시보드 · 키오스크 · 모바일 UI
test/           node --test 단위 테스트
```

핵심 판정 로직(`rules.js`, `integrity.js`, `qr.js`, `time.js`, `geo.js`)은
DB와 무관한 **순수 함수**로 분리해 단위 테스트로 검증합니다.

## 주요 API

| 메서드 | 경로 | 설명 |
|---|---|---|
| GET | `/api/qr/:siteId/issue?ttl=30` | 동적 QR 토큰 + 이미지 발급 |
| POST | `/api/checkin` `/api/checkout` | QR·GPS·기기 검증 후 출퇴근 기록 |
| POST | `/api/analyze` | `{from,to}` 범위 정합성·룰 분석 실행 |
| GET | `/api/dashboard` | 오늘의 위험/52h/휴게/연장 요약 |
| GET | `/api/anomalies?status=&severity=&code=` | 이상 후보 목록 |
| POST | `/api/anomalies/:id/action` | 조치 상태 전이 + 코멘트 |
| POST | `/api/disputes` | 직원 이의제기 |
| GET | `/api/report/:employeeId` | 증빙 리포트(원본 기록·승인·조치) |
| GET | `/api/reconcile/:emp/:date` | 출입기록 vs 근태기록 불일치 |
| GET/POST | `/api/{employees,sites,schedules,...}` | 기준정보 CRUD |

조치 상태 흐름: `신규 → 확인 중 → 직원 확인 요청 → 급여 검토 → 노무 검토 → 완료`

## 기술 스택

Node.js(ESM) · Express · better-sqlite3 · qrcode · 바닐라 프론트엔드 · `node --test`.
외부 의존성을 최소화해 단일 프로세스로 실행됩니다.
