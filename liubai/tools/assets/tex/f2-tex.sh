#!/bin/zsh
# 《留白》的水纹贴图（f2-waves.png、f2-torrent.png）：从克利夫兰美术馆开放获取（CC0）的原作扫描里把墨取出来，做成 8 位灰度 PNG。
# 贴图里只有“墨的浓淡”（白 = 墨，黑 = 无墨），没有颜色；颜色一律在 src/render/glsl.ts 里。
# 原图不进项目：放在项目外，把原图目录作为第一个参数传进来。清单见同目录 f2-manifest.json。
#
# 用法：zsh tools/assets/tex/f2-tex.sh <原图目录>
#   f2-waves.png    512×128，横竖都可平铺：谢时臣《巫峡云涛图》（Clouds and Waves at the Wu Gorge，CMA 1968.213）
#                   峡口的一束束波纹。溪、河水纹笔里的枯润（水纹的形状是程序画的，这张只管笔里的墨浓墨淡）。
#   f2-torrent.png  256×512，竖着可平铺：同一卷里的急湍（竖的一丝丝水线）。瀑布每一股里的水丝。
set -e
F=${FFMPEG:-ffmpeg}
HERE=${0:A:h}
SRC=${1:?用法：zsh tools/assets/tex/f2-tex.sh <原图目录>}
OUT=$HERE/../../../public/tex
mkdir -p $OUT
TMP=$(mktemp -d)
trap 'rm -rf $TMP' EXIT

# 取墨：墨 = 1 − 像素 / 当地的绢色。绢色 = 周围较亮的像素（膨胀四次）再大半径模糊；先轻轻模糊一下去掉绢丝的纹。
# inkalpha <原图> <x> <y> <w> <h> <预模糊> <绢色模糊> <增益> <输出>
inkalpha() {
  local in=$1 x=$2 y=$3 w=$4 h=$5 pre=$6 S=$7 G=$8 out=$9
  $F -v error -y -i "$in" -filter_complex "
[0]crop=$((w+256)):$((h+256)):$((x-128)):$((y-128)),format=gray,gblur=sigma=${pre},split[a][b];
[b]dilation,dilation,dilation,dilation,gblur=sigma=${S}[bg];
[a][bg]blend=all_expr='clip((1-A/max(B,1))*255*${G},0,255)',crop=${w}:${h}:128:128,lut=y='clip((val-30)*1.5,0,255)'
" "$out"
}

# 横向接缝：把最右 K 列叠到最左 K 列上渐变过去（N+K 宽 → N 宽）
wrapx() {
  local in=$1 N=$2 K=$3 out=$4
  $F -v error -y -i "$in" -filter_complex "
[0]split[p][q];
[p]crop=${N}:ih:0:0[a];
[q]crop=${K}:ih:${N}:0,pad=${N}:ih:0:0[b];
[a][b]blend=all_expr='if(lt(X,${K}),A*(X/${K})+B*(1-X/${K}),A)'
" "$out"
}
# 竖向接缝：同上，最下 K 行叠到最上 K 行
wrapy() {
  local in=$1 N=$2 K=$3 out=$4
  $F -v error -y -i "$in" -filter_complex "
[0]split[p][q];
[p]crop=iw:${N}:0:0[a];
[q]crop=iw:${K}:0:${N},pad=iw:${N}:0:0[b];
[a][b]blend=all_expr='if(lt(Y,${K}),A*(Y/${K})+B*(1-Y/${K}),A)'
" "$out"
}

XSC=$SRC/1968.213_full.tif

# ── 波纹：水口一带（避开左下、右上的浪花卷），600×200 → 560×152 → 两向接缝 → 512×128 ──
inkalpha $XSC 900 4210 600 200 1.2 12 2.6 $TMP/w0.png
$F -v error -y -i $TMP/w0.png -vf "scale=560:152:flags=lanczos" $TMP/w1.png
wrapx $TMP/w1.png 512 48 $TMP/w2.png
wrapy $TMP/w2.png 128 24 $TMP/w3.png
$F -v error -y -i $TMP/w3.png -pix_fmt gray $OUT/f2-waves.png

# ── 急湍：竖的一丝丝水线（右边 120 像素是树叶，不要），300×600 → 256×560 → 竖向接缝 → 256×512 ──
inkalpha $XSC 120 2900 300 600 1.2 12 2.6 $TMP/t0.png
$F -v error -y -i $TMP/t0.png -vf "scale=256:560:flags=lanczos" $TMP/t1.png
wrapy $TMP/t1.png 512 48 $TMP/t2.png
$F -v error -y -i $TMP/t2.png -pix_fmt gray $OUT/f2-torrent.png

echo "wrote $OUT/f2-waves.png $OUT/f2-torrent.png"
