@echo off
setlocal
set "TUBERX_USER_DATA=%APPDATA%\TuberX-V3-test"
if not exist "%TUBERX_USER_DATA%" mkdir "%TUBERX_USER_DATA%"
>>"%TUBERX_USER_DATA%\launch-times.txt" echo %date% %time% - launch requested
start "" "%~dp0TuberX-Portable-0.3.15-V3-test-x64.exe"
