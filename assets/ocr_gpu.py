#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Local GPU OCR helper for dsh-robot-arm (RapidOCR ONNX Runtime).

Usage:
  python ocr_gpu.py --check
  python ocr_gpu.py --image <path> --json [--cpu]

--check prints JSON with available providers and selected GPU backend
(dml / cuda / null). The plugin only invokes this helper when a GPU
provider (DmlExecutionProvider / CUDAExecutionProvider) is available.
No network/cloud OCR is ever used.
"""
import json
import sys
import time


def probe():
    info = {"ok": False, "gpu": None, "module": None, "providers": [], "error": None}
    try:
        import onnxruntime as ort
    except Exception as e:  # noqa: BLE001
        info["error"] = "onnxruntime import failed: %s" % e
        return info
    info["providers"] = list(ort.get_available_providers())
    if "DmlExecutionProvider" in info["providers"]:
        info["gpu"] = "dml"
    elif "CUDAExecutionProvider" in info["providers"]:
        info["gpu"] = "cuda"
    try:
        import rapidocr_onnxruntime  # noqa: F401
        info["module"] = "rapidocr_onnxruntime"
    except Exception as e:  # noqa: BLE001
        try:
            import rapidocr  # noqa: F401
            info["module"] = "rapidocr"
        except Exception:
            info["error"] = "rapidocr import failed: %s" % e
            return info
    info["ok"] = bool(info["module"] == "rapidocr_onnxruntime")
    return info


def run_image(path, force_cpu=False):
    info = probe()
    if not info.get("ok"):
        raise RuntimeError("rapidocr_onnxruntime is required: %s" % (info.get("error") or "not installed"))
    from rapidocr_onnxruntime import RapidOCR
    backends = []
    if info.get("gpu") and not force_cpu:
        backends.append(info["gpu"])
    backends.append("cpu")
    last_error = None
    for backend in backends:
        use_dml = backend == "dml"
        use_cuda = backend == "cuda"
        try:
            t0 = time.time()
            engine = RapidOCR(
                det_use_dml=use_dml,
                cls_use_dml=use_dml,
                rec_use_dml=use_dml,
                det_use_cuda=use_cuda,
                cls_use_cuda=use_cuda,
                rec_use_cuda=use_cuda,
            )
            result, _elapse = engine(path)
            infer_ms = int((time.time() - t0) * 1000)
            blocks = []
            for item in result or []:
                if not isinstance(item, (list, tuple)) or len(item) < 3:
                    continue
                box, text, score = item[0], item[1], item[2]
                try:
                    box = [[float(p[0]), float(p[1])] for p in box]
                except Exception:
                    continue
                blocks.append({"text": str(text), "score": float(score), "box": box})
            return {
                "ok": True,
                "backend": backend,
                "infer_ms": infer_ms,
                "blocks": blocks,
                "providers": info.get("providers") or [],
            }
        except Exception as e:  # noqa: BLE001
            last_error = e
            continue
    raise RuntimeError("OCR failed on all backends: %s" % last_error)


def main():
    args = sys.argv[1:]
    if "--check" in args:
        print(json.dumps(probe(), ensure_ascii=False))
        return 0
    if "--image" in args:
        i = args.index("--image")
        if i + 1 >= len(args):
            print(json.dumps({"ok": False, "error": "missing image path"}))
            return 2
        path = args[i + 1]
        try:
            out = run_image(path, force_cpu="--cpu" in args)
            print(json.dumps(out, ensure_ascii=False))
            return 0
        except Exception as e:  # noqa: BLE001
            print(json.dumps({"ok": False, "error": str(e)}, ensure_ascii=False))
            return 1
    print(json.dumps({"ok": False, "error": "usage: ocr_gpu.py --check | --image <path> --json"}))
    return 2


if __name__ == "__main__":
    sys.exit(main())
