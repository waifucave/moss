/* Encode 120 frames of 1280x720 I420 through the system libopenh264 and print per-frame time. */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <wels/codec_api.h>

static int cmp(const void *a, const void *b) {
  double x = *(const double *)a, y = *(const double *)b;
  return x < y ? -1 : x > y;
}

static double now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000.0 + t.tv_nsec / 1e6;
}

int main(void) {
  const char *runner = getenv("SCREEN_RUNNER");
  if (!runner) runner = "linux";
  const int W = 1280, H = 720, N = 120;
  ISVCEncoder *enc = NULL;
  if (WelsCreateSVCEncoder(&enc) != 0 || !enc) {
    printf("[screen] %s openh264_encode=false (can't run: WelsCreateSVCEncoder)\n", runner);
    return 0;
  }
  SEncParamExt p;
  (*enc)->GetDefaultParams(enc, &p);
  p.iUsageType = CAMERA_VIDEO_REAL_TIME;
  p.iPicWidth = W;
  p.iPicHeight = H;
  p.iTargetBitrate = 4000000;
  p.iMaxBitrate = 4000000;
  p.iRCMode = RC_BITRATE_MODE;
  p.fMaxFrameRate = 30;
  p.bEnableFrameSkip = false;
  p.iSpatialLayerNum = 1;
  p.iTemporalLayerNum = 1;
  p.sSpatialLayers[0].iVideoWidth = W;
  p.sSpatialLayers[0].iVideoHeight = H;
  p.sSpatialLayers[0].fFrameRate = 30;
  p.sSpatialLayers[0].iSpatialBitrate = 4000000;
  p.sSpatialLayers[0].iMaxSpatialBitrate = 4000000;
  int rc = (*enc)->InitializeExt(enc, &p);
  if (rc != 0) {
    printf("[screen] %s openh264_encode=false (can't run: InitializeExt %d)\n", runner, rc);
    return 0;
  }
  unsigned char *y = malloc(W * H * 3 / 2);
  unsigned char *u = y + W * H, *v = u + W * H / 4;
  double ms[120];
  int ok = 0, idr = 0;
  size_t bytes = 0;
  unsigned rng = 12345;
  for (int i = 0; i < N; i++) {
    for (int r = 0; r < H; r++)
      for (int c = 0; c < W; c++) y[r * W + c] = (unsigned char)(((c + i * 3) & 0xff) ^ ((r >> 2) & 0xff));
    int bx = (i * 7) % (W - 256), by = (i * 5) % (H - 256);
    for (int r = by; r < by + 256; r++)
      for (int c = bx; c < bx + 256; c++) {
        rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5;
        y[r * W + c] = rng & 0xff;
      }
    memset(u, 100 + (i % 40), W * H / 4);
    memset(v, 150, W * H / 4);
    SSourcePicture pic;
    memset(&pic, 0, sizeof pic);
    pic.iColorFormat = videoFormatI420;
    pic.iPicWidth = W;
    pic.iPicHeight = H;
    pic.iStride[0] = W;
    pic.iStride[1] = W / 2;
    pic.iStride[2] = W / 2;
    pic.pData[0] = y;
    pic.pData[1] = u;
    pic.pData[2] = v;
    pic.uiTimeStamp = i * 33;
    SFrameBSInfo info;
    memset(&info, 0, sizeof info);
    double t0 = now_ms();
    rc = (*enc)->EncodeFrame(enc, &pic, &info);
    ms[i] = now_ms() - t0;
    if (rc == 0 && info.eFrameType != videoFrameTypeSkip) {
      ok++;
      if (info.eFrameType == videoFrameTypeIDR) idr++;
      for (int l = 0; l < info.iLayerNum; l++)
        for (int n = 0; n < info.sLayerInfo[l].iNalCount; n++) bytes += info.sLayerInfo[l].pNalLengthInByte[n];
    }
  }
  qsort(ms, N, sizeof ms[0], cmp);
  if (ok == N) printf("[screen] %s openh264_encode=true\n", runner);
  else printf("[screen] %s openh264_encode=false (encoded %d of %d frames)\n", runner, ok, N);
  printf("[screen] %s openh264_encode_ms_p50=%.2f\n", runner, ms[N / 2]);
  printf("[screen] %s openh264_encode_ms_p95=%.2f\n", runner, ms[(int)((N - 1) * 0.95 + 0.5)]);
  printf("[screen] %s openh264_idr_frames=%d\n", runner, idr);
  printf("[screen] %s openh264_stream_bytes=%zu\n", runner, bytes);
  (*enc)->Uninitialize(enc);
  WelsDestroySVCEncoder(enc);
  free(y);
  return 0;
}
