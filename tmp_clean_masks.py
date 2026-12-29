from pathlib import Path
from PIL import Image
import numpy as np
from scipy import ndimage

ROOT = Path(r"C:\Users\hp\OneDrive\Desktop\E-TANAW\.modelwork")

def clean(path: Path, remove_border_soil: bool, rgb_source: Path | None = None) -> Path:
    image = np.array(Image.open(path).convert("RGBA"))
    if rgb_source:
        image[:, :, :3] = np.array(Image.open(rgb_source).convert("RGBA"))[:, :, :3]
    rgb = image[:, :, :3]
    alpha = image[:, :, 3]

    # Remove tiny disconnected matte islands. These are the green flecks that
    # sit outside the main plantation silhouette in the intro render.
    opaque = alpha > 0
    labels, count = ndimage.label(opaque, structure=np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]]))
    sizes = np.bincount(labels.ravel())
    tiny = np.zeros_like(opaque)
    for label in range(1, count + 1):
        if sizes[label] < 100:
            tiny |= labels == label
    rgb[tiny] = 0
    alpha[tiny] = 0

    if remove_border_soil:
        # Brown soil is a dark, warm-color component connected to the image
        # border. Internal tan paths do not touch the border and remain intact.
        brown = (
            (alpha > 0)
            & (rgb[:, :, 0] > rgb[:, :, 1] * 1.20)
            & (rgb[:, :, 1] > rgb[:, :, 2] * 1.10)
            & (rgb[:, :, 2] < 150)
        )
        soil_labels, soil_count = ndimage.label(brown, structure=np.ones((3, 3), dtype=np.uint8))
        edge_labels = set()
        height, width = alpha.shape
        for label in range(1, soil_count + 1):
            ys, xs = np.where(soil_labels == label)
            # The terrain soil band sits just inside the cutout boundary and
            # has a large footprint. Internal paths stay well away from it.
            if len(xs) and (xs.min() <= 10 or xs.max() >= width - 11 or ys.max() >= height - 20):
                edge_labels.add(label)
        for label in edge_labels:
            edge = soil_labels == label
            rgb[edge] = 0
            alpha[edge] = 0

    image[:, :, 3] = alpha
    output = ROOT / (path.stem + "_clean.png")
    Image.fromarray(image).save(output)
    print(output, "transparent", int((alpha == 0).sum()))
    return output

clean(ROOT / "tex_obj_recovered.png", True)
# The finished blend already repairs ground RGB from tex_obj while preserving
# the terrain alpha mask. Reconstruct that same state before cleaning soil.
clean(ROOT / "tex_ground_recovered.png", True, ROOT / "tex_obj_recovered.png")
