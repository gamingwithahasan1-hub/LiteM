@echo off
cd /d "%~dp0"
echo Building LiteM Android APK (512MB RAM / 1GB Storage Optimized)...

call npm install --legacy-peer-deps
if errorlevel 1 goto :fail

call npm run build
if errorlevel 1 goto :fail

if exist "android\app\src\main\assets\www" rmdir /s /q "android\app\src\main\assets\www"
mkdir "android\app\src\main\assets\www"
xcopy /E /I /Y "dist\*" "android\app\src\main\assets\www\" > nul
if errorlevel 1 goto :fail

echo Web assets synced to android\app\src\main\assets\www\

if exist "android\gradlew.bat" (
    pushd android
    call gradlew.bat assembleDebug
    if errorlevel 1 (
        popd
        goto :fail
    )
    popd
    echo.
    echo Build complete! APK location:
    echo android\app\build\outputs\apk\debug\app-debug.apk
    pause
    exit /b 0
)

where gradle >nul 2>nul
if %errorlevel%==0 (
    pushd android
    call gradle assembleDebug
    if errorlevel 1 (
        popd
        goto :fail
    )
    popd
    echo.
    echo Build complete! APK location:
    echo android\app\build\outputs\apk\debug\app-debug.apk
    pause
    exit /b 0
)

echo.
echo Web assets are ready in android\app\src\main\assets\www\
echo Open the "android" folder in Android Studio and click:
echo   Build ^> Build Bundle(s) / APK(s) ^> Build APK(s)
echo to generate the installable .apk file.
pause
exit /b 0

:fail
echo.
echo Android build preparation failed! See the error message above.
pause
exit /b 1
