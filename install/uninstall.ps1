# Removes the Premiere panel link. Leaves models and settings in %APPDATA%\Eavesdrop (delete that folder by hand if you want them gone).
$Link = Join-Path $env:APPDATA 'Adobe\CEP\extensions\com.ellie.eavesdrop'
if (Test-Path $Link) { cmd /c rmdir "$Link"; Write-Host "Removed $Link" } else { Write-Host "Panel was not installed." }
