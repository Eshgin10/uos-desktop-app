param([Parameter(Mandatory=$true)][string]$Artifact)
$ErrorActionPreference = 'Stop'
if (-not $env:UTOPIA_CERT_THUMBPRINT -or -not $env:UTOPIA_SIGNTOOL) {
  throw 'Configure UTOPIA_CERT_THUMBPRINT and UTOPIA_SIGNTOOL on the trusted Windows release machine.'
}
$cert = Get-Item ('Cert:\CurrentUser\My\' + $env:UTOPIA_CERT_THUMBPRINT)
if (-not $cert.HasPrivateKey -or $cert.NotAfter -le (Get-Date)) { throw 'A valid publisher certificate with an accessible signing key is required.' }
& $env:UTOPIA_SIGNTOOL sign /sha1 $cert.Thumbprint /fd SHA256 /tr 'http://timestamp.digicert.com' /td SHA256 $Artifact
if ($LASTEXITCODE -ne 0) { throw 'Signing failed. Do not distribute this release.' }
& $env:UTOPIA_SIGNTOOL verify /pa /all $Artifact
if ($LASTEXITCODE -ne 0) { throw 'Signature verification failed. Do not distribute this release.' }
$signature = Get-AuthenticodeSignature $Artifact
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne $cert.Thumbprint) {
  throw 'The release does not have the expected trusted publisher signature.'
}
