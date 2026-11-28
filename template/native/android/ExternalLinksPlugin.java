package YOUR_APPLICATION_PACKAGE;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Opens external http(s) links (privacy policy, store pages) outside the WebView.
 * Capacitor's own Bridge.launchIntent catches only ActivityNotFoundException, so a
 * default handler whose activity is not exported threw SecurityException and crashed
 * the game. A failed launch falls back to the system chooser; the app's own origin
 * and server.allowNavigation hosts still load in the WebView.
 */
@CapacitorPlugin(name = "ExternalLinks")
public class ExternalLinksPlugin extends Plugin {
    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        String scheme = url.getScheme();
        if (!"http".equals(scheme) && !"https".equals(scheme)) return null;
        Uri app = Uri.parse(getBridge().getAppUrl());
        if (scheme.equals(app.getScheme()) && app.getHost() != null && app.getHost().equals(url.getHost())) return null;
        // Hosts listed in server.allowNavigation stay in the WebView, as Capacitor itself does.
        if (getBridge().getAppAllowNavigationMask().matches(url.getHost())) return null;

        Intent view = new Intent(Intent.ACTION_VIEW, url);
        try {
            getActivity().startActivity(view);
        } catch (ActivityNotFoundException | SecurityException e) {
            try {
                getActivity().startActivity(Intent.createChooser(view, null));
            } catch (ActivityNotFoundException | SecurityException ignored) {
                // No handler can open the link: stay in the game.
            }
        }
        return true;
    }
}
