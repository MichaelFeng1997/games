#!/bin/sh
# 从一张截图里裁一块出来放大看细节： tools/crop.sh 输入.png 输出.png x y 宽 高 [放大倍数]
in="$1"; out="$2"; x="$3"; y="$4"; w="$5"; h="$6"; z="${7:-2}"
sips -c "$h" "$w" --cropOffset "$y" "$x" "$in" --out "$out" >/dev/null
sips -z $((h * z)) $((w * z)) "$out" >/dev/null
