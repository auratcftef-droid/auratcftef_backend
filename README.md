# AURA Platform Backend

The backend is the TypeScript API and domain-service layer for AURA's student, manager, and administrator applications. It exposes HTTP routes through Express, applies authentication and request middleware, coordinates application services, and persists platform records through Prisma and PostgreSQL. The repository also contains infrastructure adapters and integrations for realtime features, messaging, media, AI/speech, payments, and email.

The project is broad and contains legacy/overlapping models and services. This README describes the code structure and schema currently present; it does not certify every route or third-party integration as active in production.

## System position

```mermaid
flowchart LR
  Student[Student Next.js app] --> API[Express / TypeScript API]
  Manager[Manager Next.js app] --> API
  Admin[Admin Next.js app] --> API
  API --> Middleware[Auth, validation, rate limiting, errors]
  Middleware --> Routes[HTTP routes and controllers]
  Routes --> Domain[Domain use-cases / services]
  Domain --> Infra[Prisma, Redis, queues, events, provider adapters]
  Infra --> DB[(PostgreSQL)]
  Infra --> Ext[AI, speech, email, payment, storage and RTC providers]
  API <--> RT[Socket.IO / realtime services]
```

## Main responsibilities

- Authentication, account, profile and role-related operations.
- Course catalog, content, enrolment and learner progress.
- Tests, question banks, attempts, answer persistence, assessment and feedback.
- TCF/TEF, voice and immigration simulation workflows.
- Live-session management, scheduling, attendance, reminders and realtime communication.
- Subscription plans, usage tracking, payment endpoints and webhook routes.
- Messaging, notifications, presence, posts, comments and moderation.
- File upload/management, analytics, administration, marketplace, achievements and learner progress.

These domains appear in backend routes, controllers, services and the Prisma schema. Each feature's effective behavior is defined by its implementation and runtime configuration.

## Code organization

```text
src/
├── server.ts                     # Express setup, route mounting and service lifecycle
├── config/                       # Environment, database, Redis and Swagger configuration
├── interfaces/http/
│   ├── routes/                   # HTTP endpoint families
│   ├── controllers/              # Request-to-use-case adapters
│   └── middleware/               # Auth, validation, upload, rate limit and error handling
├── domain/use-cases/              # Feature and business services
│   ├── simulations/              # Shared, voice and immigration simulation services
│   ├── test/                     # Test creation, attempts and analytics
│   ├── subscriptions/            # Usage tracking
│   └── admin/                    # Administrative service areas
├── infrastructure/               # Prisma, queue, cache, event, email, VAPI, gateway adapters
├── shared/                       # Types, errors, logging, sanitization, tokens and AI helpers
└── tests/                        # Test and validation utilities
prisma/
├── schema.prisma                 # PostgreSQL data model
└── seed.ts                       # Seed entry point
```

The code has layered boundaries—routes/controllers, domain use cases, infrastructure, and shared utilities—but not every feature necessarily follows identical dependency-inversion rules. Avoid assuming that service filenames alone guarantee an implementation is complete or used.

## HTTP and runtime behavior

`src/server.ts` creates an Express app and HTTP server, configures security headers and CORS, rate limits, parses requests, enables compression and logging, exposes Swagger UI, mounts route families, and registers not-found/error handling. It also starts realtime messaging and background services, including a message-queue worker, reminder scheduler, monitoring, live-session status jobs and subscription usage reset jobs where initialization succeeds. Startup performs database/Redis health checks. Shutdown handlers stop selected services gracefully.

Representative route groups include authentication, users, courses, tests, subscriptions, live sessions, content, analytics, admin, manager, messaging, notifications, file uploads, payment, Agora, AI, voice and immigration simulations, marketplace, moderation, search and presence. The server wiring and route source are authoritative for exact path prefixes and middleware.

Swagger UI is registered by the server. Confirm the configured path and generated specification in `src/config/swagger.ts` and `src/server.ts`; endpoint details should be taken from actual route declarations rather than this summary.

## Data architecture

The Prisma datasource targets PostgreSQL and reads `DATABASE_URL` and `DIRECT_URL`; the schema sets `relationMode = "prisma"`. IDs commonly use CUIDs. Models use explicit indexes and uniqueness constraints for common query patterns and domain identity rules.

### Core entities

| Domain | Representative models | Relationships and role |
|---|---|---|
| Identity/access | `User`, `RefreshToken`, `PasswordResetToken`, role/status/tier enums | User identity and role/tier fields; refresh and reset-token records link to user |
| Learning | `Course`, `CourseLesson`, `CourseEnrollment`, `UserProgress`, `LessonProgress` | Course-to-lesson and user-to-course progress/enrolment records |
| Assessment | `Test`, `TestQuestion`, `TestAttempt`, `TestQuestionAnswer`, `QuestionBank` | Test/question/attempt/answer structure with per-attempt answer records |
| Live teaching | `LiveSession`, `LiveSessionParticipant`, `SessionReminder` | Creator, participant attendance, invitations and reminder records |
| Commerce | `SubscriptionPlan`, `Subscription`, `Payment` | Plans, user subscriptions, payment status and gateway references |
| Communication | `Message`, `ChatSession`, `ChatMessage`, `Notification`, `UserNotification` | Sender/receiver threads, chat messages and per-user notification state |
| Community | `Post`, `Comment`, `Like`, `Share`, report/moderation models | Author and engagement relationships for content |
| Simulations | `Simulation`, `TestSession`, `ImmigrationSimulation`, `VoiceSimulation`, `SimulationBooking`, `VapiCall`, `VapiTranscript` | Practice state, booking, external session identifiers, results and feedback |
| Operations/insight | `AnalyticsEvent`, `AuditLog`, `SystemSetting`, file models | Event, audit, configuration and uploaded file metadata |

Several related or similarly named models coexist (for example `CourseEnrollment` and `Enrollment`, `CourseLesson` and `Lesson`). Treat schema consolidation or assumed equivalence as unverified. JSON/String fields often hold structured simulation or answer payloads; inspect service serialization and migrations before relying on their exact shape.

```mermaid
erDiagram
  USER ||--o{ COURSE_ENROLLMENT : enrols
  COURSE ||--o{ COURSE_ENROLLMENT : has
  COURSE ||--o{ COURSE_LESSON : contains
  USER ||--o{ TEST_ATTEMPT : submits
  TEST ||--o{ TEST_ATTEMPT : receives
  TEST ||--o{ TEST_QUESTION : contains
  TEST_ATTEMPT ||--o{ TEST_QUESTION_ANSWER : records
  USER ||--o{ SUBSCRIPTION : holds
  USER ||--o{ PAYMENT : makes
  USER ||--o{ LIVE_SESSION_PARTICIPANT : attends
  LIVE_SESSION ||--o{ LIVE_SESSION_PARTICIPANT : includes
  USER ||--o{ MESSAGE : sends_or_receives
  USER ||--o{ USER_PROGRESS : tracks
```

This diagram highlights major schema relationships, not every model or all relationship constraints.

## AI, speech and simulation integrations

Backend service and integration modules include AI chat, AI evaluation, adaptive difficulty, level assessment/determination, teacher feedback, question/distractor generation, speech analysis, VAPI prompt/call/assistant management, and voice/immigration simulation components. Dependencies include multiple AI/speech SDK families (including Google Generative AI, Mistral, Azure OpenAI, OpenAI, Deepgram, AssemblyAI and Google Cloud speech packages in the manifest).

A typical integration may receive user input, validate/sanitize it, assemble provider context or prompts, call a configured external provider, map provider output to internal result structures, and persist the simulation/evaluation state. This is a general description of the service boundaries; actual provider/model selection and fallback behavior are feature-specific. No model quality, latency, or evaluation accuracy is claimed here.

Simulation models include state, user association, timing, scores/results, AI evaluation status, and provider session identifiers. External call/transcription data and personally sensitive responses require suitable retention, access, and redaction controls.

## Realtime and asynchronous work

Source contains Socket.IO and Pusher-related services, presence/messaging routes, Redis configuration and adapters, a message queue/worker, event bus/orchestration modules, reminder scheduling, and cron-style jobs. The server initializes several services at startup and stops the queue/reminder/monitoring services during graceful shutdown. Whether queue durability, retry policy, idempotency, multi-instance coordination, and job persistence are guaranteed must be confirmed in each implementation; the repository layout alone does not establish those operational properties.

## Security, validation and errors

Source includes JWT access/refresh configuration, auth and temporary-auth middleware, plan checks, validation middleware, AI input sanitization, file-upload security, production-specific rate limiting, CORS, Helmet, centralized errors, not-found handling, request logging, password utilities, and audit-related models. The environment module refuses to start without JWT secrets and requires stronger secret length in production. It also defines database, Redis, email, payment and AI configuration fields.

These controls are implementation evidence, not proof of a complete security posture. Review actual route-level authorization, webhook signature verification, object-level access checks, upload scanning, secret rotation, data retention, and deployment network rules before production use. Avoid logging tokens or personally identifiable information.

## Integrations and infrastructure

| Capability | Code/config evidence | Runtime dependency |
|---|---|---|
| SQL persistence | Prisma/PostgreSQL schema and connection module | Database URLs and schema deployment |
| Cache/realtime coordination | Redis config/adapters and Socket.IO Redis adapter dependency | Redis URL/service and configured adapter use |
| AI/speech | AI/speech services and provider SDKs | Provider keys, models, quota and region settings |
| Voice calls | VAPI services/webhooks, Twilio integration, voice simulation services | Provider accounts, webhook URLs and secrets |
| Video/live meetings | Agora service/controller and SDK | Agora project configuration and token handling |
| Email | Email service/provider and React Email templates; Brevo provider is present | Provider SMTP/API configuration |
| Payments | Payment service/routes, Stripe dependency, webhook route | Payment account, signing secret and sandbox/production mode |
| Media/files | Cloudinary and upload services | Storage credentials, upload policy and public/private delivery settings |
| Hosting | `render.yaml` web service configuration | Render environment variables and deployment setup |

Specific providers can be optional or used only on some flows. Keep credentials outside source control.

## Local development

### Requirements

- Node.js `>=18` and npm `>=9` as declared in `package.json`.
- PostgreSQL compatible with the Prisma schema.
- Redis if exercising configured cache/queue/realtime paths.
- Provider sandbox credentials only for the corresponding integrations.

### Setup

```bash
npm install
cp .env.example .env.local  # if an example file is present; otherwise create local env configuration
npx prisma generate
npx prisma migrate dev
npm run dev:local
```

The backend manifest defines `dev`, `build`, `start`, Prisma database scripts, lint, and a production deployment preparation script. `dev:local` runs the server using `NODE_ENV=local`; check `package.json` for the exact command and available environment variants. Do not run destructive commands such as `db:reset` against a shared or production database.

Common operational commands include:

```bash
npm run build
npm start
npm run db:generate
npm run db:migrate
npm run db:studio
npm run lint
```

Use the exact script names in the checked-out manifest. Apply migrations through a reviewed release process; do not use schema push as a substitute for controlled production migrations without an explicit decision.

### Environment configuration

Configuration includes database URLs, JWT and refresh secrets, email, Redis, upload limits/path, CORS, logging, payment, and AI provider variables. The checked-in configuration file defines defaults and production validation. Supply values through local untracked environment files or deployment secret stores. Never paste actual credentials into documentation, issues, logs, or commits.

## Deployment

`render.yaml` declares a Node web service named `backendaura`, builds the backend and starts it using `npm start`, with production mode and secret database/JWT variables. It also contains frontend-origin configuration. Deployment success requires the environment variables and connected services to be configured and the Prisma schema to be deployed appropriately. This YAML describes a deployment configuration, not current service health.

## Testing and quality

The repository contains focused test utilities, token/email checks and a comprehensive-platform test suite with smoke, role, transaction, and live-session test files. The package manifest includes lint/build scripts. This README makes no claim that all tests are automated in CI or currently passing. Run tests against isolated test databases and provider sandboxes; test webhook idempotency, retry behavior, role boundaries, and persisted simulation state explicitly.

## Known engineering considerations

- The Prisma schema includes overlapping/legacy model families and JSON/String payloads; understand migrations and serializers before changing data contracts.
- Several external AI, voice, payment and RTC providers make end-to-end behavior configuration-dependent.
- Long-running calls and provider webhooks need bounded timeouts, idempotent updates, and failure-state handling.
- Background jobs and realtime adapters must be evaluated for multi-instance deployment behavior.
- The server's permissive upload/body-size settings and CORS configuration deserve environment-specific review.
- Historical analysis files and scripts can contain stale assumptions; source code and schema take precedence.

## Related projects

- [AURA superproject](https://github.com/auratcftef-droid/aura-platform)
- [Student application](https://github.com/auratcftef-droid/auratcf_student_frontend)
- [Manager application](https://github.com/auratcftef-droid/auratcf_manager_frontend)
- [Admin application](https://github.com/auratcftef-droid/auratcf_admin_frontend)
