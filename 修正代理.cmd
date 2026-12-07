@echo off
chcp 65001>nul
cd /d "%~dp0"
node bin\antigravity-nsfw.mjs divert start
pause