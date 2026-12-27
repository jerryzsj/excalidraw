# Windows PowerShell 5.1. Input is raw signed 16-bit mono PCM at 16 kHz.
# Empty stdin is a capability check, never a request to open a microphone.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$culture = [Globalization.CultureInfo]::GetCultureInfo('zh-CN')
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new($culture)
$audio = [IO.MemoryStream]::new()
try {
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    [Console]::OpenStandardInput().CopyTo($audio)
    if ($audio.Length -eq 0) { return }
    if ($audio.Length -gt 960000 -or ($audio.Length % 2)) { throw 'Invalid PCM' }

    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(
        16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
        [System.Speech.AudioFormat.AudioChannel]::Mono)
    $audio.Position = 0
    $engine.SetInputToAudioStream($audio, $format)
    # Queue events for the PowerShell thread, including pauses between phrases.
    Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -SourceIdentifier Phrase
    Register-ObjectEvent -InputObject $engine -EventName RecognizeCompleted -SourceIdentifier Finished
    $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
    $done = Wait-Event -SourceIdentifier Finished -Timeout 40
    if (!$done -or $done.SourceEventArgs.Error -or $done.SourceEventArgs.Cancelled) {
        throw 'Recognition incomplete'
    }
    $phrases = Get-Event | Where-Object { $_.SourceIdentifier -eq 'Phrase' } |
        ForEach-Object { $_.SourceEventArgs.Result.Text }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($phrases -join ' '))
    [Console]::OpenStandardOutput().Write($bytes, 0, $bytes.Length)
} finally {
    Unregister-Event -SourceIdentifier Phrase -ErrorAction SilentlyContinue
    Unregister-Event -SourceIdentifier Finished -ErrorAction SilentlyContinue
    $engine.SetInputToNull()
    $engine.Dispose()
    $audio.Dispose()
}
