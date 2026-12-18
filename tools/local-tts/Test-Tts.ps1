[CmdletBinding()]
param([string]$Text = '你好，这是本机语音联调。', [ValidateRange(1,65535)][int]$Port = 8765)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
$http = [Net.Http.HttpClient]::new()
$http.Timeout = [TimeSpan]::FromSeconds(210)
try {
    $base = "http://127.0.0.1:$Port"
    $stage = 'health'
    $mode = ($http.GetStringAsync("$base/health").GetAwaiter().GetResult() | ConvertFrom-Json).mode
    $stage = 'POST /tts'
    $content = [Net.Http.StringContent]::new((@{text=$Text} | ConvertTo-Json -Compress), [Text.Encoding]::UTF8, 'application/json')
    $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::Post, "$base/tts")
    $request.Content = $content
    if ($env:PAGESAIL_TTS_ACCESS_CODE) {
        $request.Headers.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Bearer',$env:PAGESAIL_TTS_ACCESS_CODE)
    }
    $response = $http.SendAsync($request).GetAwaiter().GetResult()
    $result = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
    if (!$response.IsSuccessStatusCode) { $stage += " HTTP $([int]$response.StatusCode) $($result.error)"; throw 'request failed' }
    $expiry = [DateTimeOffset]::Parse($result.expires_at)
    if ($expiry -le [DateTimeOffset]::UtcNow) { throw 'expired' }
    $stage = 'GET audio'
    $audio = $http.GetByteArrayAsync([uri]$result.playback_url).GetAwaiter().GetResult()
    $stage = 'verify WAV'
    if ($audio.Length -le 44 -or [Text.Encoding]::ASCII.GetString($audio,0,4) -ne 'RIFF' -or
        [Text.Encoding]::ASCII.GetString($audio,8,4) -ne 'WAVE') { throw 'invalid WAV' }
    [pscustomobject]@{Mode=$mode; Status='OK'; WavBytes=$audio.Length; ExpiresAtUtc=$expiry.UtcDateTime.ToString('o')}
} catch {
    throw "TTS test failed at $stage."
} finally {
    $http.Dispose()
}
