package dev.carbon.presence;

import android.accessibilityservice.AccessibilityService;
import android.content.ComponentName;
import android.content.Context;
import android.provider.Settings;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

public class ScreenTitleAccessibilityService extends AccessibilityService {
    private static final long CACHE_TTL_MS = 2 * 60 * 60 * 1000L;
    private static final long SCAN_DEBOUNCE_MS = 500L;

    private static final Set<String> UI_NOISE = new HashSet<>(Arrays.asList(
            "play", "pause", "resume", "watch", "watch now", "stream", "download", "share",
            "watchlist", "my list", "add to list", "like", "dislike", "subtitles", "subtitle",
            "audio", "captions", "cc", "settings", "quality", "auto", "hd", "fhd", "4k",
            "1080p", "720p", "480p", "360p", "240p", "skip", "skip intro", "next", "previous",
            "episodes", "seasons", "more like this", "related", "details", "cast", "trailer",
            "home", "search", "movies", "shows", "tv shows", "series", "anime", "live", "live tv",
            "back", "close", "cancel", "ok", "yes", "no", "retry", "loading", "buffering",
            "pikashow", "netmirror", "netflix", "prime video", "hotstar", "jiohotstar",
            "stremio", "onstream", "cloudstream", "aniyomi", "hianime", "loklok",
            "server 1", "server 2", "server 3", "player 1", "player 2", "hindi", "english", "dual audio"
    ));

    private static final class CachedTitle {
        final String title;
        final long ts;

        CachedTitle(String title, long ts) {
            this.title = title;
            this.ts = ts;
        }
    }

    private static final ConcurrentHashMap<String, CachedTitle> TITLE_BY_PKG = new ConcurrentHashMap<>();
    private long lastScanMs = 0L;

    public static String getObservedTitle(String pkg) {
        if (pkg == null || pkg.isEmpty()) return null;
        CachedTitle entry = TITLE_BY_PKG.get(pkg);
        if (entry == null) return null;
        if (System.currentTimeMillis() - entry.ts > CACHE_TTL_MS) {
            TITLE_BY_PKG.remove(pkg);
            return null;
        }
        return entry.title;
    }

    public static boolean isGranted(Context ctx) {
        String flat = Settings.Secure.getString(ctx.getContentResolver(), Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
        if (flat == null || flat.isEmpty()) return false;
        String target = new ComponentName(ctx, ScreenTitleAccessibilityService.class).flattenToString();
        for (String item : flat.split(":")) {
            if (item.equalsIgnoreCase(target)) return true;
        }
        return false;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null || event.getPackageName() == null) return;
        String pkg = event.getPackageName().toString();
        if (pkg.isEmpty() || pkg.equals(getPackageName())) return;
        if (!PresenceStore.isPackageAllowed(this, pkg)) return;

        long now = System.currentTimeMillis();
        if (now - lastScanMs < SCAN_DEBOUNCE_MS) return;
        lastScanMs = now;

        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) return;
        try {
            List<String> candidates = new ArrayList<>();
            collectTexts(root, candidates, 0);
            String best = pickBestTitle(candidates);
            if (best != null && !best.isEmpty()) {
                TITLE_BY_PKG.put(pkg, new CachedTitle(best, now));
            }
        } finally {
            try {
                root.recycle();
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onInterrupt() {}

    private void collectTexts(AccessibilityNodeInfo node, List<String> out, int depth) {
        if (node == null || depth > 14 || out.size() >= 60) return;
        CharSequence t = node.getText();
        if (t != null) {
            String s = t.toString().trim().replaceAll("\\s+", " ");
            if (!s.isEmpty()) out.add(s);
        }
        CharSequence desc = node.getContentDescription();
        if (desc != null) {
            String s = desc.toString().trim().replaceAll("\\s+", " ");
            if (!s.isEmpty()) out.add(s);
        }
        int count = node.getChildCount();
        for (int i = 0; i < count; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null) {
                try {
                    collectTexts(child, out, depth + 1);
                } finally {
                    try {
                        child.recycle();
                    } catch (Exception ignored) {}
                }
            }
        }
    }

    private String pickBestTitle(List<String> raw) {
        String best = null;
        int bestScore = -1;
        for (String item : raw) {
            if (item.length() < 3 || item.length() > 75) continue;
            String low = item.toLowerCase(Locale.ROOT).trim();
            if (UI_NOISE.contains(low)) continue;
            if (low.matches("^\\d{1,2}:\\d{2}(:\\d{2})?$")) continue;
            if (low.matches("^(19|20)\\d{2}$")) continue;
            if (low.matches("^[\\d.%+\\-:/\\s]+$")) continue;
            if (low.startsWith("http://") || low.startsWith("https://")) continue;
            if (low.matches("^(season|episode|ep)\\s*\\d+$")) continue;
            if (low.contains("privacy") || low.contains("cookie") || low.contains("copyright")) continue;

            int score = 10;
            if (item.contains("·") || item.contains("|")) score -= 2;
            if (item.length() >= 4 && item.length() <= 45) score += 8;
            if (item.matches(".*[A-Za-z].*")) score += 5;
            if (item.matches("(?i).*\\b(s\\d+\\s*e\\d+|episode\\s*\\d+)\\b.*")) score += 6;
            if (score > bestScore) {
                bestScore = score;
                best = item;
            }
        }
        return best;
    }
}
