import json
import struct
from pathlib import Path

GLB = Path(r"C:\Users\hp\OneDrive\Desktop\E-TANAW\frontend\public\pineapple-farm.glb")
OUT = Path(r"C:\Users\hp\OneDrive\Desktop\E-TANAW\.modelwork")
data = GLB.read_bytes()
json_length = struct.unpack_from("<I", data, 12)[0]
json_chunk_start = 20
doc = json.loads(data[json_chunk_start:json_chunk_start + json_length].rstrip(b" \0"))
bin_header = json_chunk_start + json_length
bin_length = struct.unpack_from("<I", data, bin_header)[0]
bin_start = bin_header + 8
blob = data[bin_start:bin_start + bin_length]
for image in doc["images"]:
    view = doc["bufferViews"][image["bufferView"]]
    start = view.get("byteOffset", 0)
    payload = blob[start:start + view["byteLength"]]
    path = OUT / (image["name"] + "_recovered.png")
    path.write_bytes(payload)
    print(path, len(payload))
