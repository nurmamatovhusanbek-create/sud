# Captcha model

`ddddocr-common-old.onnx` is the `common_old.onnx` text-line recogniser from the `ddddocr` project (PyPI package `ddddocr` 1.6.1, MIT licence: see `LICENSE-ddddocr.txt`).
It is read by `src/lib/captcha-ocr.ts`, which checks its SHA-256 (`b8f2ad9c…0bf68`) before loading it. Nothing is downloaded at run time.
To replace it: put the new file here, update `MODEL_FILE` and `MODEL_SHA256` in `src/lib/captcha-ocr.ts`, re-check the class indices in `src/core/captcha-ocr.ts` (`OCR_CHARS`) against the new model's charset, and run `bun test src/lib/__tests__/captcha-reader.test.ts`.
