# Optional Windows ZIP

The normal installer and self-extracting portable EXE are unchanged.
Build the additional extract-once ZIP with `bun run build:win:zip` after fetching Windows tools and the PO helper. Output: `release-zip/`. This command never publishes or overwrites the regular release output.

Extract the whole archive into a directory, then run TuberX.exe. The ZIP uses the existing userData convention; it is not a separate profile by default. Close TuberX before manually replacing the extracted directory with a newer version. Application updates open the release page instead of running the NSIS installer; engine self-updates are unaffected.

On one Windows HDD, an identical experimental V3 payload measured 26.103 s as a self-extracting EXE, 8.654 s on first ZIP launch, 0.893/0.893/1.025 s on repeated launches, and 20.114 s after Windows restart. These measurements establish the packaging trade-off, not a general performance guarantee; cold disk reads can still dominate. This optional target does not alter the maintainer's default distribution.
