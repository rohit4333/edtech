@echo off
rem Mathify — server launcher
rem 
rem Required environment variables (set before running, via system environment or .env file):
rem   DATABASE_MODE       - 'mock' or 'supabase' (default: mock)
rem   SUPABASE_URL       - Supabase project URL (required for supabase mode)
rem   SUPABASE_PUBLISHABLE_KEY - Supabase publishable key (required for supabase mode)
rem   SUPABASE_SECRET_KEY - Supabase service role key (required for supabase mode)
rem   PORT               - HTTP server port (default: 4000)
rem   NODE_ENV           - 'development' or 'production' (default: development)
rem   LOG_LEVEL          - 'info', 'warn', 'error' (default: info)
rem   SKIP_SEED          - 'true' to skip database seeding (default: false)
rem   SKIP_MIGRATIONS    - 'true' to skip migrations (default: false)
rem   SKIP_LISTEN        - 'true' to skip starting the HTTP listener (default: false)
rem 
rem Example .env file (safe to commit as .env.example — do not commit actual secrets):
rem   DATABASE_MODE=mock
rem   SUPABASE_URL=https://YOUR_PROJECT.supabase.co
rem   SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_KEY
rem   SUPABASE_SECRET_KEY=YOUR_SERVICE_ROLE_KEY
rem   PORT=4000
rem   NODE_ENV=development
rem   LOG_LEVEL=info
rem   SKIP_SEED=false
rem   SKIP_MIGRATIONS=false
rem   SKIP_LISTEN=false
rem 
rem Determine mode early
set DATABASE_MODE=%DATABASE_MODE%
if "%DATABASE_MODE%"=="" set DATABASE_MODE=mock

rem Load from .env file if environment variables not already set
rem .env is resolved relative to this batch file directory, not caller's CWD
if defined SUPABASE_URL goto env_loaded
if exist "%~dp0.env" (
  for /f "tokens=1* delims==" %%a in ("%~dp0.env") do (
    set %%a=%%b
  )
)
:env_loaded
rem -- Derive command-line args from environment variables (avoids %10% ambiguity)
set DATABASE_MODE=%DATABASE_MODE%
if "%DATABASE_MODE%"=="" set DATABASE_MODE=mock

rem -- Supabase credentials required only in supabase mode
if "%DATABASE_MODE%"=="supabase" (
  if "%SUPABASE_URL%"=="" goto env_error
  if "%SUPABASE_PUBLISHABLE_KEY%"=="" goto env_error
  if "%SUPABASE_SECRET_KEY%"=="" goto env_error
) else (
  rem In mock mode, clear any stale supabase vars
  set SUPABASE_URL=
  set SUPABASE_PUBLISHABLE_KEY=
  set SUPABASE_SECRET_KEY=
)

set PORT=%PORT%
if "%PORT%"=="" set PORT=4000

set NODE_ENV=%NODE_ENV%
if "%NODE_ENV%"=="" set NODE_ENV=development

set LOG_LEVEL=%LOG_LEVEL%
if "%LOG_LEVEL%"=="" set LOG_LEVEL=info

set SKIP_SEED=%SKIP_SEED%
if "%SKIP_SEED%"=="" set SKIP_SEED=false

set SKIP_MIGRATIONS=%SKIP_MIGRATIONS%
if "%SKIP_MIGRATIONS%"=="" set SKIP_MIGRATIONS=false

set SKIP_LISTEN=%SKIP_LISTEN%
if "%SKIP_LISTEN%"=="" set SKIP_LISTEN=false

rem Start the Node.js server
cd "%~dp0"
node server\index.js %*

exit /b 0

:env_error
echo.
echo Usage: start.bat [DATABASE_MODE] [SUPABASE_URL] [SUPABASE_PUBLISHABLE_KEY] [SUPABASE_SECRET_KEY] [PORT] [NODE_ENV] [LOG_LEVEL] [SKIP_SEED] [SKIP_MIGRATIONS] [SKIP_LISTEN]
echo.
echo Or set environment variables: DATABASE_MODE, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, SUPABASE_SECRET_KEY, PORT, NODE_ENV, LOG_LEVEL, SKIP_SEED, SKIP_MIGRATIONS, SKIP_LISTEN
echo.
echo The Supabase secret previously committed must be considered compromised.
echo The repository owner must revoke/rotate it in the Supabase Dashboard.
echo.
exit /b 1