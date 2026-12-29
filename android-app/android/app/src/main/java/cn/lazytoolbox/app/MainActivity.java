package cn.lazytoolbox.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(LazyNativePlugin.class);
        super.onCreate(savedInstanceState);
        ClipboardSyncService.startIfEnabled(this);
    }

    @Override
    public void onResume() {
        super.onResume();
        ClipboardSyncService.startIfEnabled(this);
    }
}
