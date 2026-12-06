TuberX 0.3.15 V3 - Windows x64 - unsigned experimental build
Source: GravuTrad/TuberX startup-architecture-v3, fe12fb0d0e6eb5822d1255b4fb4ebac771d5a334.
This packaging-only branch isolates the profile, disables app self-updates and does not register TuberX URL protocols. The yt-dlp updater remains functional. No artificial benchmark delay or instrumentation is included.

Extract the whole ZIP to its own directory. Close the official TuberX first. Run the EXE directly, or use Lancer-V3.cmd to record the local start-request time. Both use a separate profile by default:
%APPDATA%\TuberX-V3-test
Logs: %APPDATA%\TuberX-V3-test\logs\engine.log
Launch times (launcher only): %APPDATA%\TuberX-V3-test\launch-times.txt
Default downloads: %APPDATA%\TuberX-V3-test\downloads
The EXE is an unsigned test artifact, not an official release. Check its SHA-256 using the accompanying checksum. Do not replace your official executable. Logs can contain URLs, titles and other private information; review or redact before posting publicly.
