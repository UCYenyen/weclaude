@echo off
rem weclaude on Windows: runs the bash script next to this file with Git for Windows' bash.
setlocal
if not defined WECLAUDE_PLATFORM set "WECLAUDE_PLATFORM=CLAUDE_CODE"
set "WC_BASH="
if defined WECLAUDE_BASH set "WC_BASH=%WECLAUDE_BASH%"
if not defined WC_BASH if exist "%ProgramFiles%\Git\bin\bash.exe" set "WC_BASH=%ProgramFiles%\Git\bin\bash.exe"
if not defined WC_BASH if exist "%ProgramW6432%\Git\bin\bash.exe" set "WC_BASH=%ProgramW6432%\Git\bin\bash.exe"
if not defined WC_BASH if exist "%LocalAppData%\Programs\Git\bin\bash.exe" set "WC_BASH=%LocalAppData%\Programs\Git\bin\bash.exe"
if not defined WC_BASH for /f "delims=" %%G in ('where git.exe 2^>nul') do if not defined WC_BASH if exist "%%~dpG..\bin\bash.exe" set "WC_BASH=%%~dpG..\bin\bash.exe"
if not defined WC_BASH (
  echo weclaude needs Git for Windows, which brings bash and curl: https://git-scm.com/download/win 1>&2
  echo If it is installed somewhere else, set WECLAUDE_BASH to its bin\bash.exe. 1>&2
  exit /b 1
)
set "WC_SELF=%~dp0weclaude"
set "WC_SELF=%WC_SELF:\=/%"
"%WC_BASH%" "%WC_SELF%" %*
exit /b %ERRORLEVEL%
