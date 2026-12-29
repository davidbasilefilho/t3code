#!/bin/bash
# card-load.sh <folder> <work per pixel>: fills the graphics card like a game, on a screen without a monitor, until it is stopped. Needs sway and mpv.
D=$1; mkdir -p $D; mkdir -m 700 -p $D/rt; export XDG_RUNTIME_DIR=$D/rt HOME=$D WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDER_DRM_DEVICE=/dev/dri/renderD128; unset WAYLAND_DISPLAY DISPLAY SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE
printf 'xwayland disable\ndefault_border none\noutput HEADLESS-1 mode --custom 1920x1080@180Hz\n' >$D/c
cat >$D/h.glsl <<G
//!HOOK OUTPUT
//!BIND HOOKED
//!DESC load
vec4 hook(){ vec3 a=HOOKED_tex(HOOKED_pos).rgb+vec3(HOOKED_pos,float(frame)*.001); for(int i=0;i<$2;i++) a=fract(sin(a.yzx*12.9898)*43758.5453+a); return vec4(a,1.0); }
G
sway -c $D/c >$D/sway.log 2>&1 & S=$!; trap 'kill $M $S 2>/dev/null' EXIT TERM INT
for i in {1..60}; do w=$(ls $D/rt 2>/dev/null | grep -xE 'wayland-[0-9]+'); [ -n "$w" ] && break; sleep .1; done
WAYLAND_DISPLAY=$w mpv --no-config --vo=gpu --gpu-api=vulkan --gpu-context=waylandvk --vulkan-swap-mode=mailbox --untimed --no-audio --hwdec=no --fullscreen --glsl-shader=$D/h.glsl --term-status-msg='FPS ${estimated-vf-fps} n ${estimated-frame-number}' "av://lavfi:testsrc2=size=640x360:rate=120" >$D/mpv.log 2>&1 & M=$!; wait $M
