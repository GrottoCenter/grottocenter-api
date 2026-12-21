#!/usr/bin/env bash
# Build the small, network-free thumbnail decoder for the Linux App Service ZIP.
set -euo pipefail

version=9.1
sha256=1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433
target="$PWD/bin"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
cd "$work"
curl --fail --location --retry 3 "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz" -o source.tar.xz
echo "$sha256  source.tar.xz" | sha256sum --check
tar --no-same-owner -xf source.tar.xz --strip-components=1
./configure --disable-everything --disable-autodetect --disable-network \
  --disable-doc --disable-debug --disable-ffprobe --disable-ffplay \
  --enable-ffmpeg --enable-protocol=fd,pipe --enable-demuxer=mov,avi,mpegps,mpegvideo \
  --enable-decoder=h264,hevc,mpeg1video,mpeg2video,mpeg4,mjpeg,rawvideo,vp9,av1,msmpeg4v3 \
  --enable-parser=h264,hevc,mpegvideo,mpeg4video,mjpeg,vp9,av1 \
  --enable-filter=scale,transpose,hflip,vflip,rotate,format \
  --enable-encoder=png --enable-muxer=image2pipe --enable-zlib
make -j"$(nproc)" ffmpeg
install -Dm755 ffmpeg "$target/ffmpeg"
install -m644 COPYING.LGPLv2.1 "$target/ffmpeg.LICENSE"
"$target/ffmpeg" -version
