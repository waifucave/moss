/* CI only: a tiny PipeWire video producer for the Wayland helper's rows (.github/workflows/spike-screen.yml). It runs on a private
 * PipeWire daemon, offers one raw format (BGRx, RGBx or RGBA as asked, 320x240, 10 a second), changes its picture on three frames in
 * four and marks those with VideoDamage (the fourth carries an empty damage list), and sends the cursor as metadata (position each frame,
 * a 16x16 picture on the first frames). It prints its node id. Built on the runner against the distribution's libpipewire-0.3-dev.
 *
 *   pw-producer BGRx|RGBx|RGBA <file the node id is written to> [burst]
 *
 * burst: twenty changed frames 4 ms apart (green 0 to 57, then 250 on the last), then a still screen (empty damage) at 10 a second.
 */
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <pipewire/pipewire.h>
#include <spa/param/video/format-utils.h>
#include <spa/param/buffers.h>
#include <spa/buffer/meta.h>
#include <spa/pod/builder.h>

#define W 320
#define H 240
#define CURSOR_META_SIZE(w, h) (sizeof(struct spa_meta_cursor) + sizeof(struct spa_meta_bitmap) + (w) * (h) * 4)

struct data {
  struct pw_main_loop *loop;
  struct spa_source *timer;
  struct pw_stream *stream;
  struct spa_hook listener;
  uint32_t format;
  int seq;
  int said;
  const char *node_file;
  uint8_t shade;
  int burst;
  int period_ms;
};

static void put(uint8_t *px, uint32_t fmt, uint8_t r, uint8_t g, uint8_t b) {
  switch (fmt) {
  case SPA_VIDEO_FORMAT_RGBx: px[0] = r; px[1] = g; px[2] = b; px[3] = 0; break;
  case SPA_VIDEO_FORMAT_RGBA: px[0] = r; px[1] = g; px[2] = b; px[3] = 255; break;
  default: px[0] = b; px[1] = g; px[2] = r; px[3] = 0; break;
  }
}

static void on_process(void *userdata) {
  struct data *d = userdata;
  struct pw_buffer *b = pw_stream_dequeue_buffer(d->stream);
  if (b == NULL) return;
  struct spa_buffer *buf = b->buffer;
  uint8_t *p = buf->datas[0].data;
  if (p == NULL) { pw_stream_queue_buffer(d->stream, b); return; }
  d->seq++;
  int changed = (d->seq % 4) != 0;
  if (changed) d->shade += 37;
  if (d->burst) {
    changed = d->seq <= 20;
    if (changed) d->shade = d->seq == 20 ? 250 : (uint8_t)(d->seq * 3);
    if (d->seq == 20) {
      d->period_ms = 100;
      struct timespec t = { 0, 100 * 1000 * 1000 };
      pw_loop_update_timer(pw_main_loop_get_loop(d->loop), d->timer, &t, &t, false);
    }
  }
  int stride = W * 4;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++)
      put(p + y * stride + x * 4, d->format, 200, d->shade, (x < W / 2) ? 40 : 160);
  buf->datas[0].chunk->offset = 0;
  buf->datas[0].chunk->size = stride * H;
  buf->datas[0].chunk->stride = stride;
  struct spa_meta *dm = spa_buffer_find_meta(buf, SPA_META_VideoDamage);
  if (dm != NULL && dm->size >= sizeof(struct spa_meta_region)) {
    struct spa_meta_region *r = dm->data;
    size_t n = dm->size / sizeof(*r);
    for (size_t i = 0; i < n; i++) r[i].region = SPA_REGION(0, 0, 0, 0);
    if (changed) r[0].region = SPA_REGION(0, 0, W, H);
  }
  struct spa_meta_cursor *mc = spa_buffer_find_meta_data(buf, SPA_META_Cursor, sizeof(*mc));
  if (mc != NULL) {
    mc->id = 1;
    mc->flags = 0;
    mc->position.x = 10 + (d->seq % 100);
    mc->position.y = 20;
    mc->hotspot.x = 2;
    mc->hotspot.y = 3;
    if (d->seq < 5) {
      mc->bitmap_offset = sizeof(*mc);
      struct spa_meta_bitmap *bm = SPA_PTROFF(mc, mc->bitmap_offset, struct spa_meta_bitmap);
      bm->format = SPA_VIDEO_FORMAT_RGBA;
      bm->size.width = 16;
      bm->size.height = 16;
      bm->stride = 16 * 4;
      bm->offset = sizeof(*bm);
      uint8_t *bp = SPA_PTROFF(bm, bm->offset, uint8_t);
      for (int i = 0; i < 16 * 16; i++) { bp[i * 4] = 255; bp[i * 4 + 1] = 0; bp[i * 4 + 2] = 0; bp[i * 4 + 3] = 255; }
    } else {
      mc->bitmap_offset = 0;
    }
  }
  pw_stream_queue_buffer(d->stream, b);
}

static void on_timeout(void *userdata, uint64_t expirations) {
  struct data *d = userdata;
  (void)expirations;
  pw_stream_trigger_process(d->stream);
}

static void on_state(void *userdata, enum pw_stream_state old, enum pw_stream_state state, const char *error) {
  struct data *d = userdata;
  (void)old;
  printf("producer state=%s%s%s\n", pw_stream_state_as_string(state), error ? " error=" : "", error ? error : "");
  if (!d->said && (state == PW_STREAM_STATE_PAUSED || state == PW_STREAM_STATE_STREAMING)) {
    uint32_t id = pw_stream_get_node_id(d->stream);
    if (id != SPA_ID_INVALID) {
      d->said = 1;
      printf("producer node=%u\n", id);
      FILE *f = fopen(d->node_file, "w");
      if (f) { fprintf(f, "%u\n", id); fclose(f); }
    }
  }
  fflush(stdout);
  struct timespec t = { 0, (long)d->period_ms * 1000 * 1000 };
  if (state == PW_STREAM_STATE_STREAMING)
    pw_loop_update_timer(pw_main_loop_get_loop(d->loop), d->timer, &t, &t, false);
  else if (state == PW_STREAM_STATE_PAUSED)
    pw_loop_update_timer(pw_main_loop_get_loop(d->loop), d->timer, NULL, NULL, false);
}

static void on_param_changed(void *userdata, uint32_t id, const struct spa_pod *param) {
  struct data *d = userdata;
  if (param == NULL || id != SPA_PARAM_Format) return;
  uint8_t buffer[1024];
  struct spa_pod_builder b = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
  const struct spa_pod *params[3];
  params[0] = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_ParamBuffers, SPA_PARAM_Buffers,
      SPA_PARAM_BUFFERS_buffers, SPA_POD_CHOICE_RANGE_Int(4, 2, 8),
      SPA_PARAM_BUFFERS_blocks, SPA_POD_Int(1),
      SPA_PARAM_BUFFERS_size, SPA_POD_Int(W * 4 * H),
      SPA_PARAM_BUFFERS_stride, SPA_POD_Int(W * 4),
      SPA_PARAM_BUFFERS_dataType, SPA_POD_CHOICE_FLAGS_Int((1 << SPA_DATA_MemFd)));
  params[1] = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_ParamMeta, SPA_PARAM_Meta,
      SPA_PARAM_META_type, SPA_POD_Id(SPA_META_VideoDamage),
      SPA_PARAM_META_size, SPA_POD_CHOICE_RANGE_Int(sizeof(struct spa_meta_region) * 16, sizeof(struct spa_meta_region) * 1, sizeof(struct spa_meta_region) * 16));
  params[2] = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_ParamMeta, SPA_PARAM_Meta,
      SPA_PARAM_META_type, SPA_POD_Id(SPA_META_Cursor),
      SPA_PARAM_META_size, SPA_POD_CHOICE_RANGE_Int(CURSOR_META_SIZE(64, 64), CURSOR_META_SIZE(1, 1), CURSOR_META_SIZE(256, 256)));
  pw_stream_update_params(d->stream, params, 3);
}

static const struct pw_stream_events events = {
  PW_VERSION_STREAM_EVENTS,
  .state_changed = on_state,
  .param_changed = on_param_changed,
  .process = on_process,
};

int main(int argc, char *argv[]) {
  struct data d = { 0 };
  if (argc < 3) { fprintf(stderr, "usage: pw-producer BGRx|RGBx|RGBA <node file>\n"); return 2; }
  d.format = strcmp(argv[1], "RGBx") == 0 ? SPA_VIDEO_FORMAT_RGBx : strcmp(argv[1], "RGBA") == 0 ? SPA_VIDEO_FORMAT_RGBA : SPA_VIDEO_FORMAT_BGRx;
  d.node_file = argv[2];
  d.burst = argc > 3 && strcmp(argv[3], "burst") == 0;
  d.period_ms = d.burst ? 4 : 100;
  pw_init(&argc, &argv);
  d.loop = pw_main_loop_new(NULL);
  d.timer = pw_loop_add_timer(pw_main_loop_get_loop(d.loop), on_timeout, &d);
  d.stream = pw_stream_new_simple(pw_main_loop_get_loop(d.loop), "moss-test-producer",
      pw_properties_new(PW_KEY_MEDIA_CLASS, "Video/Source", PW_KEY_NODE_NAME, "moss-test-producer", NULL), &events, &d);
  uint8_t buffer[1024];
  struct spa_pod_builder b = SPA_POD_BUILDER_INIT(buffer, sizeof(buffer));
  const struct spa_pod *params[1];
  params[0] = spa_pod_builder_add_object(&b, SPA_TYPE_OBJECT_Format, SPA_PARAM_EnumFormat,
      SPA_FORMAT_mediaType, SPA_POD_Id(SPA_MEDIA_TYPE_video),
      SPA_FORMAT_mediaSubtype, SPA_POD_Id(SPA_MEDIA_SUBTYPE_raw),
      SPA_FORMAT_VIDEO_format, SPA_POD_Id(d.format),
      SPA_FORMAT_VIDEO_size, SPA_POD_Rectangle(&SPA_RECTANGLE(W, H)),
      SPA_FORMAT_VIDEO_framerate, SPA_POD_Fraction(&SPA_FRACTION(10, 1)));
  pw_stream_connect(d.stream, PW_DIRECTION_OUTPUT, PW_ID_ANY, PW_STREAM_FLAG_DRIVER | PW_STREAM_FLAG_MAP_BUFFERS, params, 1);
  pw_main_loop_run(d.loop);
  pw_stream_destroy(d.stream);
  pw_main_loop_destroy(d.loop);
  return 0;
}
