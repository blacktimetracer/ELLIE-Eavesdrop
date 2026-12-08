@echo off
rem Runs the Eavesdrop engine in a console window so you can watch its log.
cd /d "%~dp0..\backend"
".venv\Scripts\python.exe" -m eavesdrop.server --no-idle-exit
pause
