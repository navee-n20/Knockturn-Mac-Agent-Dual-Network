# Knockturn Mac Agent - Dual Network

## Server-side Timesheet and LMS verification

The Mac Agent invokes two Supabase Edge Functions:

- `timesheet-verify` checks daily plans, timesheet enforcement, and admin batch status.
- `lms-verify` checks approved leave and permission records.

The functions use Supabase `createClient()` against the three Supabase projects. The existing `TIMESHEET_DB_URL` and `LMS_DATABASE_URL` values remain Supabase project URLs; they are not PostgreSQL connection strings. No `pg` connection is made by the Electron application.

Each function validates the registered Mac Agent device token against `mac_agent_devices`, derives the employee code and role from the Application Supabase project, and limits employee requests to the registered employee. Only Admin/Superadmin devices may request other employees or batch results. The functions perform read-only queries and do not require schema or RLS changes.

### Backend deployment secrets

Configure these as hosted Edge Function secrets, not in the Mac build environment:

| Secret | Purpose |
| --- | --- |
| `APPLICATION_SUPABASE_URL` | Application Supabase project URL |
| `APPLICATION_SUPABASE_SERVICE_ROLE_KEY` | Server-side device-token and employee lookup |
| `TIMESHEET_DB_URL` | Existing Timesheet Supabase project URL |
| `TIMESHEET_SERVICE_ROLE_KEY` | Server-side Timesheet API access |
| `LMS_DATABASE_URL` | Existing LMS Supabase project URL |
| `LMS_SERVICE_ROLE_KEY` | Server-side LMS API access |

The manual `Deploy Timesheet and LMS verification functions` workflow also requires `SUPABASE_ACCESS_TOKEN` and `SUPABASE_PROJECT_REF`. It runs Edge Function tests/type checks before setting hosted secrets and deploying both functions. Do not copy service-role secrets to the Mac Agent build workflow.

### Mac build configuration and network

The macOS build uses only the public Application Supabase URL and anon key. Runtime `.env` copying filters out database URLs/configuration, passwords, and service-role keys, and the macOS workflow no longer requests the Timesheet/LMS URL secrets.

Compliance API calls use HTTPS. When Supabase endpoint selection chooses the office HTTP gateway, verification calls use the configured external HTTPS gateway instead; that HTTPS route must be reachable from the office network. The device token is never sent over the office HTTP connection.

### Verification

The Edge Function unit tests cover employee scoping, admin target authorization, ISO date validation, leave priority, and date conversion. Deployment integration checks still need the hosted secrets and a test employee with suitable Timesheet/LMS records. The DMG must be built and exercised on macOS; a successful CI build alone is not confirmation of daily plan, leave, or permission behavior.
