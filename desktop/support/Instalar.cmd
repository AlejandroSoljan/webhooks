@echo off
rem Asisto | Version: 5.00.380 | Fecha: 2026-12-16
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Instalar.ps1"
set "ASISTO_EXIT=%ERRORLEVEL%"
echo.
if not "%ASISTO_EXIT%"=="0" (
  echo LA INSTALACION NO SE COMPLETO. Revisa el error de arriba.
) else (
  echo PROCESO COMPLETADO. Segui las instrucciones que aparecen arriba.
)
echo Esta ventana permanecera abierta para que puedas leer el resultado.
pause
exit /b %ASISTO_EXIT%
