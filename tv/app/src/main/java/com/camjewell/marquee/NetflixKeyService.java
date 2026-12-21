package com.camjewell.marquee;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityEvent;

/**
 * Opens Marquee when the Netflix button on the SHIELD remote is pressed. The remote sends
 * KEYCODE_BUTTON_12 for that button (/system/usr/keylayout/Vendor_0955_Product_7217.kl), and the
 * SHIELD's own settings can't remap it. An accessibility service that filters key events sees the
 * key before the system launches Netflix, and consumes it.
 *
 * Off until turned on, from Settings > Device Preferences > Accessibility, or over ADB:
 *   settings put secure enabled_accessibility_services com.camjewell.marquee/.NetflixKeyService
 *   settings put secure accessibility_enabled 1
 */
public class NetflixKeyService extends AccessibilityService {

    @Override
    protected boolean onKeyEvent(KeyEvent event) {
        if (event.getKeyCode() != KeyEvent.KEYCODE_BUTTON_12) return false;
        // Game controllers can send BUTTON_12 too; leave those alone.
        if ((event.getSource() & (InputDevice.SOURCE_GAMEPAD | InputDevice.SOURCE_JOYSTICK)) != 0
                && (event.getSource() & InputDevice.SOURCE_KEYBOARD) == 0) return false;
        if (event.getAction() == KeyEvent.ACTION_UP) {
            Intent open = new Intent(this, MainActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
            startActivity(open);
        }
        return true; // consume both the press and the release
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) { }

    @Override
    public void onInterrupt() { }
}
