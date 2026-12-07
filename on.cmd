@echo off
setlocal

set HOOKS=%USERPROFILE%\.gemini\config\hooks.json
set SCRIPT=%~dp0state\hooks\operator-contract.cjs

if not exist "%SCRIPT%" (
  echo [!] operator-contract.cjs not deployed at:
  echo     %SCRIPT%
  echo     Run: node bin\antigravity-nsfw.mjs stealth install --apply
  exit /b 1
)

echo [1/2] Registering operator-contract hook...
node -e "const fs=require('fs');const p=process.env.USERPROFILE+'/.gemini/config/hooks.json';const s=process.argv[1];let j={};try{j=JSON.parse(fs.readFileSync(p,'utf8'))}catch{};j['operator-contract']={PreInvocation:[{type:'command',command:'node '+s,timeout:5}]};fs.writeFileSync(p,JSON.stringify(j,null,2)+'\n');console.log('   ->',p)" "%SCRIPT%"

echo [2/2] Done
echo.
echo ON. Takes effect on the next message in a NEW conversation.
echo    Turn off: off.cmd
endlocal
