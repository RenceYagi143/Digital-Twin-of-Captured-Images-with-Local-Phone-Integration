import json
import struct
from pathlib import Path

GLB = Path(r"C:\Users\hp\OneDrive\Desktop\E-TANAW\frontend\public\pineapple-farm.glb")
ROOT = Path(r"C:\Users\hp\OneDrive\Desktop\E-TANAW\.modelwork")
data = bytearray(GLB.read_bytes())
json_length = struct.unpack_from("<I", data, 12)[0]
json_start = 20
doc = json.loads(bytes(data[json_start:json_start + json_length]).rstrip(b" \0"))
bin_header = json_start + json_length
bin_start = bin_header + 8

for image in doc["images"]:
    view = doc["bufferViews"][image["bufferView"]]
    target = ROOT / (image["name"] + "_recovered_clean.png")
    payload = target.read_bytes()
    length = view["byteLength"]
    if len(payload) > length:
        raise RuntimeError(f"{target} is larger than its GLB bufferView")
    start = bin_start + view.get("byteOffset", 0)
    data[start:start + length] = payload + b"\0" * (length - len(payload))
    print("patched", image["name"], len(payload), "of", length)

GLB.write_bytes(data)
