@echo off
rem Prepares a new tablet for the registration system, over a USB cable (round 16). Double-click.
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0tablet-setup.ps1"
