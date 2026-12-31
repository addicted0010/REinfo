"""Check cached floor plans for reflections. Only the supplied image bytes are used."""
import base64
import json
import sys
from functools import lru_cache

import cv2 as cv
import numpy as np

cv.setNumThreads(2)
sift = cv.SIFT_create(nfeatures=900, contrastThreshold=0.025)
matcher = cv.BFMatcher(cv.NORM_L2)


@lru_cache(maxsize=48)
def features(index, reflected):
    raw = np.frombuffer(base64.b64decode(images[index]), np.uint8)
    img = cv.imdecode(raw, cv.IMREAD_GRAYSCALE)
    if img is None:
        return None
    if reflected:
        img = cv.flip(img, 1)
    h, w = img.shape
    scale = 500 / max(h, w)
    interp = cv.INTER_AREA if scale < 1 else cv.INTER_CUBIC
    img = cv.resize(img, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=interp)
    keys, desc = sift.detectAndCompute(img, None)
    return img, np.float32([k.pt for k in keys]), desc


def matches(left, right, reflected):
    src, dst = features(left, reflected), features(right, False)
    if src is None or dst is None:
        return False
    a, ka, da = src
    b, kb, db = dst
    if da is None or db is None or min(len(da), len(db)) < 12:
        return False
    good = [m for m, n in matcher.knnMatch(da, db, k=2) if m.distance < 0.76 * n.distance]
    if len(good) < 12:
        return False
    x = np.float32([ka[m.queryIdx] for m in good])
    y = np.float32([kb[m.trainIdx] for m in good])
    # A partial affine transform supports rotation, translation and uniform
    # scaling, but cannot turn a regular match into a reflection by itself.
    mat, mask = cv.estimateAffinePartial2D(x, y, method=cv.RANSAC, ransacReprojThreshold=4)
    if mat is None or not 0.45 <= np.linalg.norm(mat[:, 0]) <= 2.2:
        return False
    inliers = mask.ravel() == 1
    if inliers.sum() < 12:
        return False
    for points, img in [(x, a), (y, b)]:
        if cv.contourArea(cv.convexHull(points[inliers])) < img.size * 0.05:
            return False

    # Compare all ink on the union canvas, including unmatched walls. A
    # small shared logo or kitchen should not count as a mirrored apartment.
    h, w = a.shape
    corners = np.float32([[0, 0], [w, 0], [0, h], [w, h]]) @ mat[:, :2].T + mat[:, 2]
    lo = np.floor(np.minimum(corners.min(0), 0)).astype(int)
    hi = np.ceil(np.maximum(corners.max(0), b.shape[::-1])).astype(int)
    mat[:, 2] -= lo
    side = int(max(hi - lo))
    first = cv.warpAffine(255 - a, mat, (side, side))
    second = np.zeros_like(first)
    second[-lo[1]:b.shape[0] - lo[1], -lo[0]:b.shape[1] - lo[0]] = 255 - b
    for size, threshold in [(32, 0.85), (128, 0.75)]:
        u, v = [cv.resize(img, (size, size), interpolation=cv.INTER_AREA).astype(np.float32)
                for img in (first, second)]
        if (u * v).sum() < threshold * np.linalg.norm(u) * np.linalg.norm(v):
            return False
    return True


if __name__ == "__main__":
    images, pairs = json.load(sys.stdin)
    # Symmetric plans can pass both tests. Only a reflection-exclusive
    # alignment is a reason to ask for a human decision.
    print(json.dumps([matches(a, b, True) and not matches(a, b, False) for a, b in pairs]))
