# הכנת טאבלט חדש למערכת הרישום, בכבל USB מהמחשב (סבב 16).
# מתקין את האפליקציה, מגדיר אותה כמנהלת המכשיר (קיוסק), נותן לה את הרשאת המיקום (לבורר ה־Wi-Fi), קובע לטאבלט שם,
# ומעביר לו את קוד ההתקנה מהמערכת, כך שבהפעלה הראשונה הוא נרשם לבד ומאושר. הוא גם פוטר את האפליקציה ממצב החיסכון של אנדרואיד
# (Doze), כדי שהדיווחים והשליחה לא ייעצרו כשהמסך כבוי זמן רב. בטאבלט שכבר מנוהל אפשר להריץ אותו בלי קוד: רק עדכון ופטור.
# מפעילים בלחיצה כפולה על "הכנת-טאבלט.cmd" שבאותה תיקייה. adb (כלי הפיתוח של גוגל) יורד מהאתר הרשמי של גוגל אם הוא חסר.
# לפני: בטאבלט אין חשבונות (הגדרות > חשבונות), וניפוי באגים ב-USB מופעל (אפשרויות מפתח).

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$Site = 'https://rishum.school.example'
$Package = 'org.kvutza.rishum'
$Work = Join-Path $env:LOCALAPPDATA 'kvutza-tablet-setup'
New-Item -ItemType Directory -Force -Path $Work | Out-Null

# ===== the window =====
$form = New-Object System.Windows.Forms.Form
$form.Text = 'הכנת טאבלט למערכת הרישום'
$form.RightToLeft = 'Yes'; $form.RightToLeftLayout = $true
$form.Size = New-Object System.Drawing.Size(640, 600)
$form.StartPosition = 'CenterScreen'
$form.Font = New-Object System.Drawing.Font('Segoe UI', 10)

$intro = New-Object System.Windows.Forms.Label
$intro.Location = '16,12'; $intro.Size = '600,96'
$intro.Text = "1. מחברים את הטאבלט למחשב בכבל USB.`n2. בטאבלט: אין חשבונות (הגדרות > חשבונות), וניפוי באגים ב-USB מופעל.`n3. מעתיקים את קוד ההתקנה ממערכת הרישום: ניהול > טאבלטים > טאבלט חדש > קוד התקנה לרישום אוטומטי.`n4. קובעים שם לטאבלט ולוחצים ""התקנה"". (טאבלט שכבר מנוהל: בלי קוד ובלי שם, רק עדכון ופטור מחיסכון.)"
$form.Controls.Add($intro)

$nameLabel = New-Object System.Windows.Forms.Label
$nameLabel.Location = '16,116'; $nameLabel.Size = '150,24'; $nameLabel.Text = 'שם הטאבלט:'
$form.Controls.Add($nameLabel)
$nameBox = New-Object System.Windows.Forms.TextBox
$nameBox.Location = '170,114'; $nameBox.Size = '440,26'; $nameBox.MaxLength = 40
$form.Controls.Add($nameBox)

$codeLabel = New-Object System.Windows.Forms.Label
$codeLabel.Location = '16,152'; $codeLabel.Size = '150,24'; $codeLabel.Text = 'קוד ההתקנה:'
$form.Controls.Add($codeLabel)
$codeBox = New-Object System.Windows.Forms.TextBox
$codeBox.Location = '170,150'; $codeBox.Size = '440,26'; $codeBox.RightToLeft = 'No'
$form.Controls.Add($codeBox)

$go = New-Object System.Windows.Forms.Button
$go.Location = '470,190'; $go.Size = '140,34'; $go.Text = 'התקנה'
$form.Controls.Add($go)

$log = New-Object System.Windows.Forms.TextBox
$log.Location = '16,236'; $log.Size = '594,310'; $log.Multiline = $true; $log.ScrollBars = 'Vertical'; $log.ReadOnly = $true
$form.Controls.Add($log)

function Say([string]$text) { $log.AppendText($text + "`r`n"); [System.Windows.Forms.Application]::DoEvents() }

# ===== adb =====
function Find-Adb {
  $cmd = Get-Command adb -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  foreach ($p in @((Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'), (Join-Path $Work 'platform-tools\adb.exe'))) { if (Test-Path $p) { return $p } }
  Say 'מוריד את adb מהאתר של גוגל…'
  $zip = Join-Path $Work 'platform-tools.zip'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -UseBasicParsing -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile $zip
  Expand-Archive -Path $zip -DestinationPath $Work -Force
  $p = Join-Path $Work 'platform-tools\adb.exe'
  if (-not (Test-Path $p)) { throw 'ההורדה של adb נכשלה.' }
  return $p
}

function Adb([string[]]$args2) {
  # adb writes progress to stderr; in Windows PowerShell that must not count as a failure
  $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { $out = & $script:adb @args2 2>&1 | ForEach-Object { "$_" } | Out-String } finally { $ErrorActionPreference = $prev }
  return $out.Trim()
}

$go.Add_Click({
  $go.Enabled = $false
  try {
    $name = $nameBox.Text.Trim()
    $code = $codeBox.Text.Trim()
    if ($code -match 'token\s+([A-Za-z0-9_-]{20,80})') { $code = $Matches[1] }      # the whole command pasted from the system
    $enroll = [bool]$code
    if ($enroll -and -not $name) { throw 'צריך לקבוע שם לטאבלט.' }
    if ($enroll -and $code -notmatch '^[A-Za-z0-9_-]{20,80}$') { throw 'קוד ההתקנה לא תקין. מעתיקים אותו ממערכת הרישום (תקף ליומיים).' }

    $script:adb = Find-Adb
    Say "adb: $script:adb"
    $devices = (Adb @('devices')) -split "`n" | Where-Object { $_ -match "`t" }
    if (-not $devices) { throw 'לא נמצא טאבלט מחובר. בודקים את הכבל, ושניפוי באגים ב-USB מופעל בטאבלט.' }
    if ($devices.Count -gt 1) { throw 'מחוברים כמה מכשירים. משאירים רק את הטאבלט שמכינים.' }
    if ($devices -match 'unauthorized') { throw 'בטאבלט מופיעה שאלה "לאפשר ניפוי באגים ב-USB?". מאשרים בטאבלט ולוחצים שוב "התקנה".' }
    Say 'הטאבלט מחובר.'

    $owner = Adb @('shell', 'dumpsys', 'device_policy')
    $already = $owner -match "admin=ComponentInfo\{$([regex]::Escape($Package))/"
    if (-not $enroll -and -not $already) { throw 'בטאבלט חדש צריך את קוד ההתקנה ושם לטאבלט.' }
    if (-not $already) {
      $accounts = Adb @('shell', 'dumpsys', 'account')
      if ($accounts -match 'Account \{name=') { throw 'בטאבלט יש חשבון (גוגל, סמסונג וכו''). מסירים את כל החשבונות: הגדרות > חשבונות וגיבוי > ניהול חשבונות, ולוחצים שוב "התקנה".' }
    }

    Say 'מוריד את האפליקציה מהמערכת…'
    $apk = Join-Path $Work 'rishum.apk'
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -Uri "$Site/android/rishum.apk" -OutFile $apk
    Say 'מתקין את האפליקציה…'
    $r = Adb @('install', '-r', $apk)
    if ($r -notmatch 'Success') { throw "ההתקנה נכשלה: $r" }

    if ($already) { Say 'האפליקציה כבר מנהלת את המכשיר.' }
    else {
      Say 'מגדיר את האפליקציה כמנהלת המכשיר…'
      $r = Adb @('shell', 'dpm', 'set-device-owner', "$Package/$Package.kiosk.AdminReceiver")
      if ($r -notmatch 'Success|Active admin set') { throw "הגדרת מנהל המכשיר נכשלה: $r" }
    }
    Adb @('shell', 'pm', 'grant', $Package, 'android.permission.ACCESS_FINE_LOCATION') | Out-Null
    # round 16: out of Android's battery saving (Doze): reports and sending go on while the screen is off for a long time
    Adb @('shell', 'dumpsys', 'deviceidle', 'whitelist', "+$Package") | Out-Null
    Say 'האפליקציה פטורה ממצב החיסכון של אנדרואיד (השליחה ממשיכה גם כשהמסך כבוי).'
    if (-not $enroll) {
      Adb @('shell', 'am', 'start', '-n', "$Package/.MainActivity") | Out-Null
      Say ''
      Say 'הסתיים: האפליקציה עודכנה ופטורה ממצב החיסכון. אפשר לנתק את הכבל.'
      return
    }

    # the name goes Base64 (UTF-8), so a Hebrew name passes through adb unharmed; Android's own device name only when it is plain ASCII
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($name)).TrimEnd('=').Replace('+', '-').Replace('/', '_')
    if ($name -match '^[A-Za-z0-9 ._-]+$') { Adb @('shell', 'settings', 'put', 'global', 'device_name', "'$name'") | Out-Null }
    Say 'מעביר לטאבלט את קוד ההתקנה ואת השם…'
    $r = Adb @('shell', 'am', 'broadcast', '-n', "$Package/.QaReceiver", '-a', "$Package.ENROLL", '--es', 'token', $code, '--es', 'label64', $b64)
    if ($r -notmatch 'enroll=pending') { throw "העברת קוד ההתקנה נכשלה: $r" }
    Adb @('shell', 'am', 'start', '-n', "$Package/.MainActivity") | Out-Null
    Say ''
    Say "הסתיים. הטאבלט ""$name"" נרשם לבד במערכת בהפעלה הראשונה, כשהוא מחובר לאינטרנט, ומופיע במסך הטאבלטים."
    Say 'אפשר לנתק את הכבל.'
  } catch {
    Say ''
    Say ('לא הסתיים: ' + $_.Exception.Message)
  } finally { $go.Enabled = $true }
})

[void]$form.ShowDialog()
