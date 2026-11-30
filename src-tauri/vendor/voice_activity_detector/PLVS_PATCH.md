# PLVS Patch Notes

This directory vendors `voice_activity_detector` 0.2.1 (MIT) so PLVS can share
one ONNX Runtime version across its VAD engines and keep the Silero integration
auditable.

Local dependency changes:

- `ort` / `ort-sys`: `2.0.0-rc.10` to `2.0.0-rc.12`
- `ndarray`: `0.16.1` to `0.17.2`
- embedded Silero model upgraded from v5 to v6.3 (`63d4a2a7bfce8cd9bb39ed8fa0afcb5236d73e01`),
  SHA-256 `f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31`
- streaming context support: 64 samples at 16 kHz (32 at 8 kHz)
