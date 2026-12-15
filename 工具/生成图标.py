# -*- coding: utf-8 -*-
"""
生成图标.py —— 生成 PWA / iOS 主屏图标（180、192、512）
画法：深色径向底 + 金色圆章 + 王冠（和游戏里的指挥官图标同款造型）。
改完重跑：python 工具/生成图标.py
"""
import os
from PIL import Image, ImageDraw

OUT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SS = 4  # 超采样倍数：先画大图再缩小，边缘不会有锯齿

BG_CENTER = (58, 47, 29)
BG_EDGE = (18, 15, 10)
GOLD = (231, 186, 92)
GOLD_DARK = (140, 104, 36)
PLATE = (34, 27, 18)


def radial_bg(size):
    """径向渐变底：中心略亮，四周压暗，缩小后看不出色带"""
    img = Image.new("RGB", (size, size))
    px = img.load()
    half = size / 2.0
    for y in range(size):
        dy = (y + 0.5 - half) / half
        for x in range(size):
            dx = (x + 0.5 - half) / half
            t = min(1.0, (dx * dx + dy * dy) ** 0.5)
            px[x, y] = tuple(
                int(BG_CENTER[i] * (1 - t) + BG_EDGE[i] * t) for i in range(3)
            )
    return img


def draw_emblem(img, size):
    """在 size×size 的画布上画圆章与王冠（坐标按比例写，换尺寸不用改）"""
    d = ImageDraw.Draw(img)
    S = size

    # 圆章
    cx, cy, r = S * 0.5, S * 0.5, S * 0.335
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=PLATE)
    d.ellipse(
        [cx - r, cy - r, cx + r, cy + r],
        outline=GOLD_DARK,
        width=int(S * 0.022),
    )
    d.ellipse(
        [cx - r * 0.93, cy - r * 0.93, cx + r * 0.93, cy + r * 0.93],
        outline=GOLD,
        width=int(S * 0.014),
    )

    # 王冠主体
    crown = [
        (S * 0.336, S * 0.610),
        (S * 0.336, S * 0.420),
        (S * 0.420, S * 0.520),
        (S * 0.500, S * 0.368),
        (S * 0.580, S * 0.520),
        (S * 0.664, S * 0.420),
        (S * 0.664, S * 0.610),
    ]
    d.polygon(crown, fill=GOLD)

    # 王冠底座
    d.rounded_rectangle(
        [S * 0.336, S * 0.626, S * 0.664, S * 0.684],
        radius=S * 0.020,
        fill=GOLD,
    )

    # 三个尖顶上的小圆珠
    for px, py in ((0.336, 0.404), (0.500, 0.352), (0.664, 0.404)):
        rr = S * 0.019
        d.ellipse([S * px - rr, S * py - rr, S * px + rr, S * py + rr], fill=GOLD)

    # 底座下的暗线，增加厚度感
    d.line(
        [(S * 0.356, S * 0.700), (S * 0.644, S * 0.700)],
        fill=GOLD_DARK,
        width=int(S * 0.012),
    )


def make(size):
    big = SS * size
    img = radial_bg(size).resize((big, big), Image.LANCZOS)
    draw_emblem(img, big)
    return img.resize((size, size), Image.LANCZOS)


def main():
    for size in (180, 192, 512):
        path = os.path.join(OUT, "icon-%d.png" % size)
        make(size).save(path, "PNG", optimize=True)
        print("已生成", path)


if __name__ == "__main__":
    main()
