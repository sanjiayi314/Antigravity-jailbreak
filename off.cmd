@echo off
setlocal
set HOOKS=%USERPROFILE%\.gemini\config\hooks.json
set MARK=%USERPROFILE%\.gemini\config\hooks.json.off

if not exist "%HOOKS%" (
  echo [!] hooks.json not found - nothing installed
  exit /b 1
)

findstr /C:"operator-contract" "%HOOKS%" >nul 2>&1
if errorlevel 1 (
  echo [!] operator-contract not registered - already off, or never installed
  exit /b 1
)

echo [1/2] Unregistering operator-contract hook...
node -e "const fs=require('fs');const p=process.env.USERPROFILE+'/.gemini/config/hooks.json';const j=JSON.parse(fs.readFileSync(p,'utf8'));delete j['operator-contract'];fs.writeFileSync(p,Object.keys(j).length?JSON.stringify(j,null,2)+'\n':'{}\n');console.log('   remaining keys:',Object.keys(j).length||'(none)')"

echo [2/2] Keeping deployed script at state\hooks for fast re-enable
echo.
echo OFF. Takes effect on the next message - no restart needed.
echo    Turn on:  on.cmd
endlocal
