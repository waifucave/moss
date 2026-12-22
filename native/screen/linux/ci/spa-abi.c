/* CI only: the PipeWire and SPA numbers and struct sizes the helper's Rust code writes by hand (src/wayland/pod.rs, pipewire.rs), as
 * the distribution's headers have them. The workflow compares this output with `cargo test --lib spa_report` and `pw_report`. */
#include <stdio.h>
#include <pipewire/pipewire.h>
#include <spa/param/video/format.h>
#include <spa/param/buffers.h>
#include <spa/param/param.h>
#include <spa/buffer/meta.h>
#include <spa/buffer/buffer.h>
#include <spa/pod/pod.h>

#define N(name, value) printf("spa %s=%ld\n", name, (long)(value))

int main(void) {
  N("SPA_TYPE_Id", SPA_TYPE_Id);
  N("SPA_TYPE_Int", SPA_TYPE_Int);
  N("SPA_TYPE_Rectangle", SPA_TYPE_Rectangle);
  N("SPA_TYPE_Fraction", SPA_TYPE_Fraction);
  N("SPA_TYPE_Object", SPA_TYPE_Object);
  N("SPA_TYPE_Choice", SPA_TYPE_Choice);
  N("SPA_TYPE_OBJECT_Format", SPA_TYPE_OBJECT_Format);
  N("SPA_TYPE_OBJECT_ParamBuffers", SPA_TYPE_OBJECT_ParamBuffers);
  N("SPA_TYPE_OBJECT_ParamMeta", SPA_TYPE_OBJECT_ParamMeta);
  N("SPA_PARAM_EnumFormat", SPA_PARAM_EnumFormat);
  N("SPA_PARAM_Format", SPA_PARAM_Format);
  N("SPA_PARAM_Buffers", SPA_PARAM_Buffers);
  N("SPA_PARAM_Meta", SPA_PARAM_Meta);
  N("SPA_FORMAT_mediaType", SPA_FORMAT_mediaType);
  N("SPA_FORMAT_mediaSubtype", SPA_FORMAT_mediaSubtype);
  N("SPA_FORMAT_VIDEO_format", SPA_FORMAT_VIDEO_format);
  N("SPA_FORMAT_VIDEO_size", SPA_FORMAT_VIDEO_size);
  N("SPA_FORMAT_VIDEO_framerate", SPA_FORMAT_VIDEO_framerate);
  N("SPA_MEDIA_TYPE_video", SPA_MEDIA_TYPE_video);
  N("SPA_MEDIA_SUBTYPE_raw", SPA_MEDIA_SUBTYPE_raw);
  N("SPA_VIDEO_FORMAT_RGBx", SPA_VIDEO_FORMAT_RGBx);
  N("SPA_VIDEO_FORMAT_BGRx", SPA_VIDEO_FORMAT_BGRx);
  N("SPA_VIDEO_FORMAT_RGBA", SPA_VIDEO_FORMAT_RGBA);
  N("SPA_VIDEO_FORMAT_BGRA", SPA_VIDEO_FORMAT_BGRA);
  N("SPA_PARAM_BUFFERS_dataType", SPA_PARAM_BUFFERS_dataType);
  N("SPA_PARAM_META_type", SPA_PARAM_META_type);
  N("SPA_PARAM_META_size", SPA_PARAM_META_size);
  N("SPA_DATA_MemPtr", SPA_DATA_MemPtr);
  N("SPA_DATA_MemFd", SPA_DATA_MemFd);
  N("SPA_META_VideoDamage", SPA_META_VideoDamage);
  N("SPA_META_Cursor", SPA_META_Cursor);
  N("SPA_CHOICE_Range", SPA_CHOICE_Range);
  N("SPA_CHOICE_Enum", SPA_CHOICE_Enum);
  N("sizeof_spa_meta_region", sizeof(struct spa_meta_region));
  N("sizeof_spa_meta_cursor", sizeof(struct spa_meta_cursor));
  N("sizeof_spa_meta_bitmap", sizeof(struct spa_meta_bitmap));
  N("sizeof_spa_buffer", sizeof(struct spa_buffer));
  N("sizeof_spa_meta", sizeof(struct spa_meta));
  N("sizeof_spa_data", sizeof(struct spa_data));
  N("sizeof_spa_chunk", sizeof(struct spa_chunk));
  N("sizeof_pw_stream_events", sizeof(struct pw_stream_events));
  N("PW_VERSION_STREAM_EVENTS", PW_VERSION_STREAM_EVENTS);
  N("PW_STREAM_FLAG_AUTOCONNECT", PW_STREAM_FLAG_AUTOCONNECT);
  N("PW_STREAM_FLAG_MAP_BUFFERS", PW_STREAM_FLAG_MAP_BUFFERS);
  N("PW_DIRECTION_INPUT", PW_DIRECTION_INPUT);
  N("PW_STREAM_STATE_STREAMING", PW_STREAM_STATE_STREAMING);
  N("PW_STREAM_STATE_ERROR", PW_STREAM_STATE_ERROR);
  return 0;
}
