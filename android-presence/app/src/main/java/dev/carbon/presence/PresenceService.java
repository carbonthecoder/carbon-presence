package dev.carbon.presence;

import android.app.AppOpsManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStats;
import android.app.usage.UsageStatsManager;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.Process;
import android.os.SystemClock;
import android.util.Base64;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.OutputStreamWriter;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class PresenceService extends Service {
    private static final String CHANNEL_ID = "carbon_presence_sync";
    private static final int NOTIF_ID = 101;
    private static final String ACTION_TRIGGER_POLL = "dev.carbon.presence.TRIGGER_POLL";

    private static final List<String> IGNORED_MEDIA_PKGS = Arrays.asList(
            "incallui", "telecom", "dialer", "whatsapp", "telegram", "signal", "deskclock"
    );
    private static final List<String> MUSIC_PKGS = Arrays.asList(
            "spotify", "youtube.music", "youtube music", "music.youtube", "apple.music", "musicolet",
            "oto", "poweramp", "tidal", "soundcloud", "jiosaavn", "gaana", "wynk", "deezer", "foobar", "aimp", "retro"
    );
    private static final List<String> VIDEO_PKGS = Arrays.asList(
            "netflix", "primevideo", "amazon.avod", "hotstar", "jiohotstar", "jiocinema", "crunchyroll",
            "stremio", "plex", "jellyfin", "kodi", "vlc", "mpv", "mxtech", "smarttube",
            "youtube", "twitch", "bilibili", "apple.tv", "disney", "hulu", "sonyliv", "zee5", "aha", "voot",
            "pikashow", "netmirror", "mirror", "onstream", "cloudstream", "aniyomi", "saikou", "hianime", "hdhub", "cineb", "loklok"
    );
    private static final Set<String> AD_TITLES = Set.of("advertisement", "audio ad", "spotify", "spotify free", "sponsored", "commercial");
    private static final Set<String> AD_ARTISTS = Set.of("spotify", "advertisement", "audio ad", "sponsored");

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private String pausedKey = null;
    private long pausedPosMs = 0L;
    private String lastMediaSig = "";
    private String lastSentArtKey = "";
    private long lastPushMs = 0L;
    private BroadcastReceiver powerReceiver = null;

    private String activeTrackKey = null;
    private String activeTrackTitle = "";
    private String activeTrackArtist = "";
    private String activeTrackAlbum = "";
    private long activeTrackDurMs = 180000L;
    private long activeAccumMs = 0L;
    private long activeMaxPosMs = 0L;
    private long activeLastTickMs = 0L;
    private boolean activeWasPlaying = false;

    private final Runnable pollRunnable = new Runnable() {
        @Override
        public void run() {
            if (!PresenceStore.isSyncEnabled(PresenceService.this)) {
                stopSelf();
                return;
            }
            executor.execute(() -> {
                boolean hasActiveMedia = false;
                try {
                    hasActiveMedia = sampleAndPush(false);
                } catch (Exception ignored) {}
                PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
                boolean interactive = power == null || power.isInteractive();
                long delay = hasActiveMedia ? 1800L : (interactive ? 4500L : 12000L);
                mainHandler.postDelayed(this, delay);
            });
        }
    };

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
        Notification notif = buildNotification("Syncing " + BuildConfig.DEVICE_TYPE + " presence");
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_ID, notif);
        }
        powerReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                triggerPoll(PresenceService.this);
            }
        };
        IntentFilter pf = new IntentFilter();
        pf.addAction(Intent.ACTION_POWER_CONNECTED);
        pf.addAction(Intent.ACTION_POWER_DISCONNECTED);
        pf.addAction(Intent.ACTION_SCREEN_OFF);
        pf.addAction(Intent.ACTION_SCREEN_ON);
        registerReceiver(powerReceiver, pf);
        mainHandler.post(pollRunnable);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_TRIGGER_POLL.equals(intent.getAction())) {
            executor.execute(() -> {
                try { sampleAndPush(true); } catch (Exception ignored) {}
            });
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (powerReceiver != null) {
            try { unregisterReceiver(powerReceiver); } catch (Exception ignored) {}
            powerReceiver = null;
        }
        executor.shutdownNow();
        super.onDestroy();
    }

    private boolean sampleAndPush(boolean force) throws Exception {
        MediaListenerService.ensureBound(this);
        String token = PresenceStore.getToken(this);
        String url = PresenceStore.getHubUrl(this);
        if (token.isEmpty() || url.isEmpty()) {
            PresenceStore.setLastResult(this, "missing device token", false);
            return false;
        }

        long nowMs = System.currentTimeMillis();
        PowerManager power = (PowerManager) getSystemService(Context.POWER_SERVICE);
        boolean interactive = power == null || power.isInteractive();

        boolean snoozed = PresenceStore.isSnoozed(this);
        JSONObject media = snoozed ? null : readCurrentMedia(interactive);
        if (media != null) {
            String kind = media.optString("kind");
            if ("music".equals(kind) && !PresenceStore.isShareMusic(this)) media = null;
            else if ("watching".equals(kind) && !PresenceStore.isShareVideo(this)) media = null;
        }
        updateMusicCompletionTracker(media, nowMs);

        boolean isPhone = "phone".equals(BuildConfig.DEVICE_TYPE);
        double[] batt = (isPhone && PresenceStore.isShareBattery(this)) ? readBatteryInfo() : null;

        String mediaSig = (media != null)
                ? media.optString("kind") + ":" + media.optString("title") + ":" + media.optBoolean("isPaused") + ":" + (media.optLong("positionMs") / 3000L)
                : "idle";
        boolean dcInVc = !snoozed && PresenceStore.isShareDiscord(this) && MediaListenerService.isDiscordInVoiceCall();
        String fgPkgNow = interactive ? readForegroundPackage() : null;
        String hwSig = (batt != null ? (((int) batt[0]) + ":" + ((int) batt[1]) + ":" + ((int) (batt[2] * 2))) : "nobatt")
                + (snoozed ? ":snooze" : "")
                + (dcInVc ? ":dcvc" : "")
                + (fgPkgNow != null && fgPkgNow.toLowerCase(Locale.ROOT).contains("discord") ? ":dcfg" : "");
        String sig = mediaSig + "|" + hwSig;

        boolean hasQueued = PresenceStore.peekCompleted(this) != null;
        long elapsedSincePush = nowMs - lastPushMs;
        boolean playing = media != null && !media.optBoolean("isPaused", false);
        if (!force && !hasQueued && sig.equals(lastMediaSig) && elapsedSincePush < 12000L) {
            return playing;
        }

        JSONObject payload = new JSONObject();
        payload.put("device", BuildConfig.DEVICE_TYPE);
        payload.put("profile", PresenceStore.isPrivateProfile() ? "private" : "main");
        if (isPhone && batt != null) {
            JSONObject battObj = new JSONObject();
            battObj.put("percent", (int) batt[0]);
            battObj.put("charging", batt[1] > 0.5);
            payload.put("battery", battObj);
            if (batt[2] > 0.0) payload.put("tempC", Math.round(batt[2] * 10.0) / 10.0);
            if (batt[3] > 0.0) payload.put("wattageW", Math.round(batt[3] * 10.0) / 10.0);
            JSONObject netObj = new JSONObject();
            netObj.put("type", readNetworkType());
            payload.put("network", netObj);
        }
        if (dcInVc) {
            payload.put("activeApp", "Discord");
            payload.put("appDetail", "in vc · mobile");
            payload.put("appKind", "discord");
        } else if (interactive) {
            String fg = fgPkgNow;
            if (fg != null && fg.toLowerCase(Locale.ROOT).contains("discord") && PresenceStore.isShareDiscord(this)) {
                payload.put("activeApp", "Discord");
                payload.put("appDetail", "on discord · mobile");
                payload.put("appKind", "discord");
            } else if (fg != null && PresenceStore.isPackageAllowed(this, fg)) {
                String label = resolveAppLabel(fg);
                String customTxt = PresenceStore.getPackageCustomText(this, fg);
                if (customTxt.isEmpty()) customTxt = PresenceStore.getGlobalCustomText(this);
                String kindOvr = PresenceStore.getPackageKindOverride(this, fg);
                payload.put("activeApp", label);
                if (!customTxt.isEmpty()) payload.put("appDetail", customTxt);
                if (!kindOvr.isEmpty()) payload.put("appKind", kindOvr);
            }
        }
        if (media != null) {
            payload.put("media", media);
        }
        JSONObject pending = PresenceStore.peekCompleted(this);
        if (pending != null) {
            payload.put("eventId", pending.optString("eventId"));
            payload.put("completedTrack", pending);
        }

        boolean ok = postJson(url, token, payload);
        if (ok) {
            lastPushMs = nowMs;
            lastMediaSig = sig;
            if (pending != null) {
                PresenceStore.popCompleted(this);
            }
            String desc = (media != null) ? (media.optString("kind") + ": " + media.optString("title")) : "idle online";
            PresenceStore.setLastResult(this, desc, true);
        } else {
            PresenceStore.setLastResult(this, "offline (queued: " + PresenceStore.queueSize(this) + ")", false);
        }
        return playing;
    }

    private void updateMusicCompletionTracker(JSONObject media, long nowMs) {
        boolean isMusic = media != null && "music".equals(media.optString("kind")) && !media.optBoolean("isAd", false);
        String key = isMusic ? (media.optString("artist").toLowerCase(Locale.ROOT) + ":" + media.optString("title").toLowerCase(Locale.ROOT)) : null;
        boolean isPlaying = isMusic && !media.optBoolean("isPaused", false);

        if (activeTrackKey != null && !activeTrackKey.equals(key)) {
            long tail = activeWasPlaying ? Math.min(15000L, Math.max(0L, nowMs - activeLastTickMs)) : 0L;
            long dur = Math.max(30000L, activeTrackDurMs);
            long listened = activeWasPlaying ? Math.min(dur, activeAccumMs + tail) : Math.min(dur, activeAccumMs);
            long required = Math.max(30000L, minOfLong((long) (dur * 0.98), dur - 3000L));
            long minReal = Math.max(30000L, (long) (dur * 0.90));
            if (dur > 30000L && activeAccumMs >= minReal && listened >= required && !activeTrackTitle.trim().isEmpty()) {
                try {
                    JSONObject track = new JSONObject();
                    track.put("eventId", BuildConfig.DEVICE_TYPE + ":" + activeTrackKey + ":" + nowMs);
                    track.put("title", activeTrackTitle);
                    track.put("artist", activeTrackArtist.trim().isEmpty() ? "Unknown Artist" : activeTrackArtist);
                    track.put("album", activeTrackAlbum);
                    track.put("durationMs", dur);
                    track.put("listenedMs", listened);
                    PresenceStore.enqueueCompleted(this, track);
                } catch (Exception ignored) {}
            }
            activeTrackKey = null;
        }

        if (isMusic && key != null && media != null) {
            long pos = media.optLong("positionMs", 0L);
            long rawDur = media.optLong("durationMs", 180000L);
            long dur = rawDur > 30000L ? rawDur : 180000L;
            if (!key.equals(activeTrackKey)) {
                activeTrackKey = key;
                activeTrackTitle = media.optString("title");
                activeTrackArtist = media.optString("artist");
                activeTrackAlbum = media.optString("album");
                activeTrackDurMs = dur;
                activeAccumMs = pos;
                activeMaxPosMs = pos;
                activeLastTickMs = nowMs;
                activeWasPlaying = isPlaying;
            } else {
                if (activeWasPlaying && isPlaying) {
                    activeAccumMs += Math.min(15000L, Math.max(0L, nowMs - activeLastTickMs));
                }
                activeLastTickMs = nowMs;
                activeWasPlaying = isPlaying;
                if (pos > activeMaxPosMs) activeMaxPosMs = pos;
                if (pos > activeAccumMs && pos - activeAccumMs <= 12000L) activeAccumMs = pos;
                activeTrackDurMs = dur;
            }
        }
    }

    private static long minOfLong(long a, long b) {
        return Math.min(a, b);
    }

    private JSONObject readCurrentMedia(boolean interactive) {
        boolean notifGranted = MediaListenerService.isGranted(this);

        String fgTvPkg = null;
        if ("tv".equals(BuildConfig.DEVICE_TYPE)) {
            if (PresenceStore.isTvSleepClear(this) && !interactive) {
                return null;
            }
            fgTvPkg = readForegroundPackage();
            if (fgTvPkg != null) {
                String fLow = fgTvPkg.toLowerCase(Locale.ROOT);
                if (fLow.contains("tvlauncher") || fLow.contains("leanbacklauncher") || fLow.contains("ambient") || fLow.contains("backdrop")) {
                    return null;
                }
            }
        }

        List<MediaController> controllers = null;
        if (notifGranted) {
            MediaSessionManager msm = (MediaSessionManager) getSystemService(Context.MEDIA_SESSION_SERVICE);
            if (msm != null) {
                try {
                    controllers = msm.getActiveSessions(new ComponentName(this, MediaListenerService.class));
                } catch (SecurityException ignored) {}
            }
        }

        MediaController bestCtrl = null;
        PlaybackState bestPb = null;
        String bestTitle = "";
        String bestArtist = "";
        int bestScore = -1;

        if (controllers != null) {
            for (MediaController c : controllers) {
                String rawPkg = c.getPackageName();
                String pkg = rawPkg.toLowerCase(Locale.ROOT);
                if (containsAny(pkg, IGNORED_MEDIA_PKGS)) continue;
                if (!PresenceStore.isPackageAllowed(this, rawPkg)) continue;

                PlaybackState pb = c.getPlaybackState();
                if (pb == null) continue;
                int st = pb.getState();
                boolean isPlay = st == PlaybackState.STATE_PLAYING
                        || st == PlaybackState.STATE_BUFFERING
                        || st == PlaybackState.STATE_FAST_FORWARDING
                        || st == PlaybackState.STATE_REWINDING;
                boolean isPause = st == PlaybackState.STATE_PAUSED;
                if (!isPlay && !isPause) continue;

                MediaMetadata meta = c.getMetadata();
                String kind = resolveKindForPackage(rawPkg);
                String title = "";
                String artist = "";
                if (meta != null) {
                    String rawTitle = safeStr(meta.getString(MediaMetadata.METADATA_KEY_TITLE));
                    String dispTitle = safeStr(meta.getString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE));
                    String album = safeStr(meta.getString(MediaMetadata.METADATA_KEY_ALBUM));
                    String dispSub = safeStr(meta.getString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE));
                    String metaArtist = firstNonEmpty(
                            meta.getString(MediaMetadata.METADATA_KEY_ARTIST),
                            meta.getString(MediaMetadata.METADATA_KEY_ALBUM_ARTIST),
                            meta.getString(MediaMetadata.METADATA_KEY_DISPLAY_DESCRIPTION)
                    );
                    if ("watching".equals(kind)) {
                        boolean looksLikeEp = rawTitle.matches("(?i)^((s\\d+\\s*[:\\-]?\\s*)?(e|ep|episode)\\s*\\d+.*|part\\s*\\d+.*)$");
                        String showCandidate = firstNonEmpty(album, dispSub, metaArtist);
                        if (!showCandidate.isEmpty() && (looksLikeEp || (!dispTitle.isEmpty() && !dispTitle.equalsIgnoreCase(rawTitle)))) {
                            title = !dispTitle.isEmpty() && !dispTitle.equalsIgnoreCase(rawTitle) ? dispTitle : showCandidate;
                            artist = !rawTitle.isEmpty() && !rawTitle.equalsIgnoreCase(title) ? rawTitle : dispSub;
                        } else if (!album.isEmpty() && !album.equalsIgnoreCase(rawTitle) && !rawTitle.isEmpty()) {
                            title = album;
                            artist = rawTitle;
                        } else {
                            title = firstNonEmpty(dispTitle, rawTitle);
                            artist = firstNonEmpty(dispSub, metaArtist, album);
                        }
                    } else {
                        title = firstNonEmpty(rawTitle, dispTitle);
                        artist = firstNonEmpty(metaArtist, dispSub);
                    }
                }
                if (title.isEmpty()) {
                    String[] notifMeta = MediaListenerService.findNotificationMeta(rawPkg);
                    if (notifMeta != null) {
                        title = notifMeta[0];
                        if (artist.isEmpty()) artist = notifMeta[1];
                    }
                }
                if (title.isEmpty()) continue;

                boolean isMusic = "music".equals(kind);
                int score = (isPlay ? 100 : 10) + (isMusic ? 5 : 0);
                if (score > bestScore) {
                    bestScore = score;
                    bestCtrl = c;
                    bestPb = pb;
                    bestTitle = title;
                    bestArtist = artist;
                }
            }
        }

        // Fallback if DRM OTT player (Netflix/Prime/Hotstar) holds an ongoing notification without exposing MediaController
        // Also prefer foreground TV app (e.g. Pikashow, NetMirror, or any selected app) when no active playback is running
        boolean bestIsPlaying = bestPb != null && bestPb.getState() != PlaybackState.STATE_PAUSED;
        if (bestCtrl == null || ("tv".equals(BuildConfig.DEVICE_TYPE) && !bestIsPlaying && fgTvPkg != null)) {
            String[] ott = notifGranted ? MediaListenerService.findOngoingOttNotification(this, VIDEO_PKGS) : null;
            if (ott != null) {
                String rawPkg = ott[0];
                try {
                    JSONObject obj = new JSONObject();
                    obj.put("title", ott[1]);
                    obj.put("artist", ott[2]);
                    obj.put("album", "");
                    obj.put("packageName", rawPkg);
                    obj.put("app", resolveAppLabel(rawPkg));
                    obj.put("kind", "watching");
                    obj.put("durationMs", 0L);
                    obj.put("positionMs", 0L);
                    obj.put("isPlaying", true);
                    obj.put("isPaused", false);
                    obj.put("isAd", false);
                    attachVideoArtwork(obj, null, rawPkg, ott[1]);
                    return obj;
                } catch (Exception ignored) {}
            }
            if ("tv".equals(BuildConfig.DEVICE_TYPE) && fgTvPkg != null) {
                String fgLow = fgTvPkg.toLowerCase(Locale.ROOT);
                boolean isAllowed = PresenceStore.isPackageAllowed(this, fgTvPkg);
                if (isAllowed && !fgLow.contains(getPackageName().toLowerCase(Locale.ROOT))) {
                    try {
                        String appLabel = resolveAppLabel(fgTvPkg);
                        String observedTitle = ScreenTitleAccessibilityService.getObservedTitle(fgTvPkg);
                        String customText = PresenceStore.getPackageCustomText(this, fgTvPkg);
                        if (customText.isEmpty()) customText = PresenceStore.getGlobalCustomText(this);
                        String kindOvr = PresenceStore.getPackageKindOverride(this, fgTvPkg);
                        String kindVal = ("music".equals(kindOvr) || "watching".equals(kindOvr)) ? kindOvr : classifyKind(fgLow);
                        String resolvedTitle = (observedTitle != null && !observedTitle.isEmpty())
                                ? observedTitle
                                : (!customText.isEmpty() ? customText : ("watching".equals(kindVal) ? ("Watching on " + appLabel) : ("Using " + appLabel)));
                        JSONObject obj = new JSONObject();
                        obj.put("title", resolvedTitle);
                        obj.put("artist", appLabel);
                        obj.put("album", "");
                        obj.put("packageName", fgTvPkg);
                        obj.put("app", appLabel);
                        obj.put("kind", kindVal);
                        obj.put("durationMs", 0L);
                        obj.put("positionMs", 0L);
                        obj.put("isPlaying", true);
                        obj.put("isPaused", false);
                        obj.put("isAd", false);
                        return obj;
                    } catch (Exception ignored) {}
                }
            }
            if (bestCtrl == null) return null;
        }

        MediaMetadata meta = bestCtrl.getMetadata();
        String rawPkg = bestCtrl.getPackageName();
        String pkg = rawPkg.toLowerCase(Locale.ROOT);
        String kind = resolveKindForPackage(rawPkg);
        String album = meta != null ? safeStr(meta.getString(MediaMetadata.METADATA_KEY_ALBUM)) : "";
        long durMs = meta != null ? Math.max(0L, meta.getLong(MediaMetadata.METADATA_KEY_DURATION)) : 0L;

        if ("watching".equals(kind) && (pkg.contains("youtube") || pkg.contains("smarttube")) && PresenceStore.isSkipShorts(this)) {
            if (durMs > 0L && durMs < 45000L) {
                return null;
            }
        }

        boolean isPaused = bestPb.getState() == PlaybackState.STATE_PAUSED;

        long posMs = Math.max(0L, bestPb.getPosition());
        if (!isPaused && bestPb.getLastPositionUpdateTime() > 0L) {
            long delta = Math.max(0L, SystemClock.elapsedRealtime() - bestPb.getLastPositionUpdateTime());
            float speed = bestPb.getPlaybackSpeed() > 0f ? bestPb.getPlaybackSpeed() : 1f;
            posMs += (long) (delta * speed);
        }
        if (durMs > 0L) posMs = Math.min(durMs, posMs);

        String key = bestArtist.toLowerCase(Locale.ROOT) + ":" + bestTitle.toLowerCase(Locale.ROOT);
        if (isPaused) {
            if (posMs == 0L && key.equals(pausedKey) && pausedPosMs > 0L) {
                posMs = pausedPosMs;
            } else {
                pausedKey = key;
                pausedPosMs = posMs;
            }
        } else {
            pausedKey = key;
            pausedPosMs = posMs;
        }

        boolean isAd = "music".equals(kind) && isLikelyAd(bestTitle, bestArtist, durMs);
        String friendlyApp = resolveAppLabel(rawPkg);

        try {
            JSONObject obj = new JSONObject();
            obj.put("title", bestTitle);
            obj.put("artist", bestArtist);
            obj.put("album", album);
            obj.put("packageName", rawPkg);
            obj.put("app", friendlyApp);
            obj.put("kind", kind);
            obj.put("durationMs", durMs > 0L ? durMs : ("music".equals(kind) ? 180000L : 0L));
            obj.put("positionMs", posMs);
            obj.put("isPlaying", !isPaused);
            obj.put("isPaused", isPaused);
            obj.put("isAd", isAd);
            if ("watching".equals(kind)) {
                attachVideoArtwork(obj, meta, rawPkg, bestTitle);
            }
            return obj;
        } catch (Exception e) {
            return null;
        }
    }

    private void attachVideoArtwork(JSONObject obj, MediaMetadata meta, String rawPkg, String title) {
        try {
            String artUri = meta != null ? firstNonEmpty(
                    meta.getString(MediaMetadata.METADATA_KEY_ART_URI),
                    meta.getString(MediaMetadata.METADATA_KEY_ALBUM_ART_URI),
                    meta.getString(MediaMetadata.METADATA_KEY_DISPLAY_ICON_URI)
            ) : "";
            if (artUri.startsWith("http://") || artUri.startsWith("https://")) {
                obj.put("cover", artUri);
                return;
            }
            String cacheKey = rawPkg + ":" + title;
            if (cacheKey.equals(lastSentArtKey)) {
                return;
            }
            Bitmap bmp = null;
            if (meta != null) {
                bmp = meta.getBitmap(MediaMetadata.METADATA_KEY_ART);
                if (bmp == null) bmp = meta.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
                if (bmp == null) bmp = meta.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON);
            }
            if (bmp == null) {
                bmp = MediaListenerService.findNotificationBitmap(this, rawPkg);
            }
            if (bmp != null && bmp.getWidth() >= 64 && bmp.getHeight() >= 64) {
                int maxDim = 220;
                int w = bmp.getWidth();
                int h = bmp.getHeight();
                Bitmap scaled = bmp;
                if (w > maxDim || h > maxDim) {
                    float scale = Math.min((float) maxDim / w, (float) maxDim / h);
                    scaled = Bitmap.createScaledBitmap(bmp, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), true);
                }
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                scaled.compress(Bitmap.CompressFormat.JPEG, 72, baos);
                byte[] bytes = baos.toByteArray();
                if (bytes.length > 100 && bytes.length <= 42000) {
                    obj.put("coverData", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    lastSentArtKey = cacheKey;
                }
            }
        } catch (Exception ignored) {}
    }

    private String resolveKindForPackage(String rawPkg) {
        String custom = PresenceStore.getPackageKindOverride(this, rawPkg);
        if ("music".equals(custom) || "watching".equals(custom)) return custom;
        return classifyKind(rawPkg.toLowerCase(Locale.ROOT));
    }

    private String classifyKind(String pkg) {
        if (containsAny(pkg, MUSIC_PKGS)) return "music";
        if (containsAny(pkg, VIDEO_PKGS)) return "watching";
        return "tv".equals(BuildConfig.DEVICE_TYPE) ? "watching" : "music";
    }

    private boolean isLikelyAd(String title, String artist, long durMs) {
        String t = title.toLowerCase(Locale.ROOT).trim();
        String a = artist.toLowerCase(Locale.ROOT).trim();
        if (AD_TITLES.contains(t) || AD_ARTISTS.contains(a)) return true;
        if (durMs > 0L && durMs <= 36000L) return true;
        return !a.isEmpty() && t.equals(a) && (durMs == 0L || durMs <= 90000L);
    }

    private double[] readBatteryInfo() {
        BatteryManager bm = (BatteryManager) getSystemService(Context.BATTERY_SERVICE);
        Intent intent = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        int level = intent != null ? intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) : -1;
        int scale = intent != null ? intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100) : 100;
        int pct = (level >= 0 && scale > 0)
                ? (level * 100) / scale
                : (bm != null ? bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) : 100);
        int status = intent != null ? intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1) : -1;
        boolean charging = status == BatteryManager.BATTERY_STATUS_CHARGING
                || status == BatteryManager.BATTERY_STATUS_FULL
                || (bm != null && bm.isCharging());
        int rawTemp = intent != null ? intent.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) : 0;
        double tempC = rawTemp > 0 ? rawTemp / 10.0 : 0.0;

        double wattageW = 0.0;
        if (charging && bm != null) {
            int voltageMv = intent != null ? intent.getIntExtra(BatteryManager.EXTRA_VOLTAGE, 0) : 0;
            int currentUa = Math.abs(bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW));
            if (voltageMv > 1000 && currentUa > 1000) {
                double amps = currentUa > 10000 ? (currentUa / 1_000_000.0) : (currentUa / 1000.0);
                double watts = (voltageMv / 1000.0) * amps;
                if (watts > 0.5 && watts < 150.0) wattageW = watts;
            }
        }
        return new double[]{Math.max(0, Math.min(100, pct)), charging ? 1.0 : 0.0, tempC, wattageW};
    }

    private String readNetworkType() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return "unknown";
        Network net = cm.getActiveNetwork();
        if (net == null) return "offline";
        NetworkCapabilities caps = cm.getNetworkCapabilities(net);
        if (caps == null) return "offline";
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return "wifi";
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return "cellular";
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return "ethernet";
        return "online";
    }

    private String readForegroundPackage() {
        if (!hasUsagePermission(this)) return null;
        UsageStatsManager usm = (UsageStatsManager) getSystemService(Context.USAGE_STATS_SERVICE);
        if (usm == null) return null;
        long end = System.currentTimeMillis();
        UsageEvents events = usm.queryEvents(end - 45_000L, end);
        String topPkg = null;
        if (events != null) {
            UsageEvents.Event ev = new UsageEvents.Event();
            while (events.hasNextEvent()) {
                events.getNextEvent(ev);
                if (ev.getEventType() == UsageEvents.Event.ACTIVITY_RESUMED) {
                    topPkg = ev.getPackageName();
                }
            }
        }
        if (topPkg == null) {
            List<UsageStats> stats = usm.queryUsageStats(UsageStatsManager.INTERVAL_DAILY, end - 12 * 3600_000L, end);
            if (stats != null) {
                long bestTs = 0L;
                for (UsageStats st : stats) {
                    if (st != null && st.getLastTimeUsed() > bestTs) {
                        bestTs = st.getLastTimeUsed();
                        topPkg = st.getPackageName();
                    }
                }
            }
        }
        return topPkg;
    }

    private String resolveAppLabel(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            return pm.getApplicationLabel(ai).toString();
        } catch (Exception e) {
            int dot = pkg.lastIndexOf('.');
            return dot >= 0 && dot < pkg.length() - 1 ? pkg.substring(dot + 1) : pkg;
        }
    }

    private boolean postJson(String endpoint, String token, JSONObject payload) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(endpoint).openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(4000);
            conn.setReadTimeout(4000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("x-device-token", token);
            try (OutputStreamWriter w = new OutputStreamWriter(conn.getOutputStream(), StandardCharsets.UTF_8)) {
                w.write(payload.toString());
            }
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Carbon Presence Sync", NotificationManager.IMPORTANCE_LOW);
            ch.setShowBadge(false);
            if (nm != null) nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification(String text) {
        PendingIntent pi = PendingIntent.getActivity(
                this,
                0,
                new Intent(this, MainActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT
        );
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        return b.setSmallIcon(R.drawable.ic_carbon_logo)
                .setContentTitle("Carbon Presence")
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(pi)
                .build();
    }

    private static boolean containsAny(String haystack, List<String> needles) {
        for (String n : needles) {
            if (haystack.contains(n)) return true;
        }
        return false;
    }

    private static String safeStr(String s) {
        return s == null ? "" : s.trim();
    }

    private static String firstNonEmpty(String... items) {
        for (String s : items) {
            if (s != null && !s.trim().isEmpty()) return s.trim();
        }
        return "";
    }

    public static void start(Context ctx) {
        Intent i = new Intent(ctx, PresenceService.class);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    public static void triggerPoll(Context ctx) {
        Intent i = new Intent(ctx, PresenceService.class).setAction(ACTION_TRIGGER_POLL);
        if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i);
        else ctx.startService(i);
    }

    public static boolean hasUsagePermission(Context ctx) {
        AppOpsManager appOps = (AppOpsManager) ctx.getSystemService(Context.APP_OPS_SERVICE);
        if (appOps == null) return false;
        int mode = Build.VERSION.SDK_INT >= 29
                ? appOps.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.getPackageName())
                : appOps.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.getPackageName());
        return mode == AppOpsManager.MODE_ALLOWED;
    }
}
