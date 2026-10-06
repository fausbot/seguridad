@echo off
chcp 65001 > nul
title Motor Laya - Test de Fotos Trampa y Ataques
echo.
echo ==========================================================
echo   EJECUTANDO PRUEBA DE ATAQUES CONTROLADOS EN LAYA
echo ==========================================================
echo.
python auditor_laya\test_ataques.py
echo.
pause
