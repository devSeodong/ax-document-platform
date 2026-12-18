<div align="center">

<img src="frontend/public/logo.png" alt="AX Docs" width="96" />

# AX Docs

**프로젝트별 문서를 모으고, GPT·RAG로 검색하고, 교정하고, 퀴즈까지 만드는 AI 문서 플랫폼**

![FastAPI](https://img.shields.io/badge/FastAPI-009688?logo=fastapi&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js_16-000000?logo=nextdotjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL_+_pgvector-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker_Compose-2496ED?logo=docker&logoColor=white)
![Tailwind](https://img.shields.io/badge/Tailwind_CSS_4-06B6D4?logo=tailwindcss&logoColor=white)

</div>

---

## 화면

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/dashboard.png" alt="대시보드" /><br /><sub><b>대시보드</b> — 문서 처리 현황과 파이프라인</sub></td>
    <td width="50%"><img src="docs/screenshots/project.png" alt="프로젝트·폴더" /><br /><sub><b>프로젝트·폴더</b> — 폴더별 문서와 처리 상태</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/rag.png" alt="RAG 챗봇" /><br /><sub><b>RAG 챗봇</b> — 출처와 신뢰도를 함께 표시</sub></td>
    <td width="50%"><img src="docs/screenshots/document.png" alt="문서 오타 검증" /><br /><sub><b>문서 오타 검증</b> — 문서의 오류를 찾아 승인·반려</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/proofread.png" alt="맞춤법 검사기" /><br /><sub><b>맞춤법 검사기</b> — 입력한 글을 바로 교정</sub></td>
    <td width="50%"><img src="docs/screenshots/quiz-bank.png" alt="문제은행" /><br /><sub><b>문제은행</b> — 문서에서 AI로 생성한 문제</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/quiz-result.png" alt="퀴즈 결과" /><br /><sub><b>퀴즈 결과</b> — 점수, 난이도·분야별 정답률, 오답노트</sub></td>
    <td width="50%"><img src="docs/screenshots/ai-ops.png" alt="AI 운영" /><br /><sub><b>AI 운영</b> — 토큰 사용량과 비용 집계</sub></td>
  </tr>
</table>

> 화면의 문서와 데이터는 모두 직접 만든 가상의 샘플입니다.

## 주요 기능

| 기능 | 설명 |
|---|---|
| **문서 관리** | 프로젝트·폴더 단위로 문서를 업로드합니다. PDF, DOCX를 파싱하고 스캔본은 OCR(Tesseract, 한글 포함)로 읽습니다. |
| **RAG 검색·챗봇** | 문서를 청킹해 임베딩하고, 질문에 맞는 근거를 찾아 출처와 함께 답합니다. 임베딩은 로컬 모델로 처리해 문서가 외부로 나가지 않습니다. |
| **AI 교정** | 맞춤법·띄어쓰기·문법·표현을 교정합니다. 교정 항목과 고유명사 예외는 설정으로 정합니다. |
| **AI 퀴즈** | 문서에서 문제를 자동 생성하고, 문제은행·문제집·응시·결과까지 이어서 관리합니다. 생성은 백그라운드 작업(202 + 폴링)으로 진행됩니다. |
| **AI 운영** | LLM 호출 수·토큰·추정 비용을 일별로 집계합니다. |
| **알림·푸시** | 인앱 알림과 Web Push(VAPID)를 지원합니다. PWA로 설치할 수 있습니다. |
| **인증** | 개발용 mock 로그인과 Google OAuth를 지원합니다. |

> OpenAI 키가 없어도 실행됩니다. 키가 비어 있으면 규칙 기반 Mock 프로바이더로 자동 전환됩니다.

## 구조

```
ax-document-platform/
├── backend/             FastAPI · SQLAlchemy · Alembic
│   ├── app/api/v1/      라우터 (documents, rag, proofread, quiz, ...)
│   ├── app/services/    비즈니스 로직 (LLM, RAG, 퀴즈 생성, ...)
│   └── alembic/         DB 마이그레이션
├── frontend/            Next.js 16 · React 19 · Tailwind CSS 4
├── docker-compose.yml   db + backend + frontend
└── .env.example         compose용 환경 변수
```

## 빠른 시작

### 1. 환경 변수 준비

```bash
cp .env.example .env
cp backend/.env.example backend/.env
```

`backend/.env`에서 최소한 아래 값을 바꿉니다.

- `JWT_SECRET` — 임의의 긴 문자열
- `OPENAI_API_KEY` — 선택. 비우면 Mock 프로바이더가 쓰입니다.

### 2. 실행

```bash
docker compose up --build
```

처음 실행할 때는 PyTorch와 임베딩 모델을 받느라 시간이 걸립니다. 백엔드는 시작할 때 `alembic upgrade head`를 자동으로 적용합니다.

| 서비스 | 주소 |
|---|---|
| 프론트엔드 | http://localhost:3000 |
| 백엔드 API | http://localhost:8000 (문서: `/docs`) |
| PostgreSQL | `localhost:5433` |

포트는 루트 `.env`의 `FRONTEND_PORT`, `BACKEND_PORT`, `POSTGRES_PORT`로 바꿀 수 있습니다.

## 설정

주요 환경 변수는 `backend/.env.example`에 주석과 함께 정리되어 있습니다.

| 변수 | 설명 |
|---|---|
| `LLM_PROVIDER` | `auto`(키가 있으면 OpenAI, 없으면 Mock) |
| `OPENAI_MODEL` | 사용할 모델 |
| `AUTH_PROVIDERS` | `["mock"]` 또는 `["mock","google"]` |
| `EMBEDDING_MODEL_NAME` | 로컬 임베딩 모델 (기본 `nlpai-lab/KURE-v1`) |
| `PROOFREAD_CATEGORIES` | 교정할 오류 유형 |
| `VAPID_*` | Web Push 키 |

## 개발

`docker-compose.yml`은 개발 모드로 구성되어 있습니다. 백엔드는 `uvicorn --reload`, 프론트엔드는 `next dev`로 실행되고 소스가 컨테이너에 마운트됩니다. 코드를 고치면 바로 반영됩니다. 운영 배포에서는 백엔드의 `--reload`를 빼고 프론트엔드를 `next build`로 빌드하세요.

DB 스키마를 바꿨다면 마이그레이션을 만듭니다.

```bash
docker compose exec backend alembic revision --autogenerate -m "설명"
docker compose exec backend alembic upgrade head
```

## 디자인 토큰

색과 모서리 반경은 `frontend/src/app/globals.css`의 `@theme`에서 한 번에 바꿀 수 있습니다. 강조색은 `--color-primary`(인디고 `#4f46e5`)입니다.

## 보안

- `.env` 파일은 커밋하지 않습니다. `.gitignore`에 포함되어 있습니다.
- 운영에서는 `JWT_SECRET`, DB 비밀번호, API 키를 반드시 바꾸세요.
