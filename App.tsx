import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Alert,
  Switch,
  Platform,
  ActivityIndicator,
  AppState,
  Linking,
  StatusBar as RNStatusBar,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';
import { getApiBaseUrl, isAuthExpiredError, isNetworkRequestError, limsMobileApi } from './src/api/limsClient';
import {
  OfflineTask,
  clearOfflineQueue,
  enqueueOfflineTask,
  flushOfflineQueue,
  getOfflineQueue,
} from './src/utils/offlineQueue';
import { takeNewPopups } from './src/utils/alertPopups';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

type TabKey = 'SCAN' | 'ALERTS' | 'ACCOUNT';

// While items are waiting, check this often whether the LIMS server is reachable again.
const AUTO_SYNC_INTERVAL_MS = 30_000;
// While the app is open, check for new alerts this often.
const ALERT_CHECK_INTERVAL_MS = 20_000;

function getEasProjectId(): string | undefined {
  const fromConfig = (Constants.expoConfig as any)?.extra?.eas?.projectId;
  const fromEas = (Constants as any)?.easConfig?.projectId;
  return fromConfig || fromEas || undefined;
}

function AppFooter() {
  return (
    <View style={styles.footer}>
      <TouchableOpacity
        accessibilityRole="link"
        style={styles.footerLinkArea}
        onPress={() =>
          Linking.openURL(`${getApiBaseUrl()}/api/v1/privacy-policy/`).catch(() =>
            Alert.alert('Privacy Policy', 'The page could not be opened on this phone.')
          )
        }
      >
        <Text style={styles.footerLink}>Privacy Policy</Text>
      </TouchableOpacity>
      <Text style={styles.footerText}>Version {Constants.expoConfig?.version ?? ''}</Text>
    </View>
  );
}

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [restoringSession, setRestoringSession] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authLoading, setAuthLoading] = useState(false);

  const [activeTab, setActiveTab] = useState<TabKey>('SCAN');
  const [permission, requestPermission] = useCameraPermissions();
  const [isScanningCamera, setIsScanningCamera] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [scanResult, setScanResult] = useState<any>(null);
  const [scanLoading, setScanLoading] = useState(false);
  const [offlineQueue, setOfflineQueue] = useState<OfflineTask[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);

  // Receipt confirmation state
  const [packagingCondition, setPackagingCondition] = useState('INTACT');
  const [moistureIntact, setMoistureIntact] = useState(true);
  const [heatVerified, setHeatVerified] = useState(true);
  const [receiptRemarks, setReceiptRemarks] = useState('');

  // Notifications state
  const [notifications, setNotifications] = useState<any[]>([]);
  const [alertsLoading, setAlertsLoading] = useState(false);

  const syncInProgressRef = useRef(false);
  // Set once the server can push to this phone; then the app does not show its own pop-ups as well.
  const pushTokenRef = useRef('');
  const alertCheckRef = useRef(false);
  const scanLockRef = useRef(false);

  // Called whenever the server says the mobile session is no longer valid.
  // The offline queue is kept on the phone and continues after the next sign-in.
  const handleAuthExpired = useCallback(() => {
    limsMobileApi.logout().catch(() => {});
    setUser(null);
    setScanResult(null);
    Alert.alert('Session Expired', 'Your LIMS session has expired. Please sign in again.');
  }, []);

  const registerForPush = async () => {
    try {
      if (Platform.OS === 'android') {
        // Android 8+ needs a channel; Android 13+ needs it before the permission prompt.
        await Notifications.setNotificationChannelAsync('default', {
          name: 'LIMS Alerts',
          importance: Notifications.AndroidImportance.HIGH,
        });
      }
      const { status: existingStatus } = await Notifications.getPermissionsAsync();
      let finalStatus = existingStatus;
      if (existingStatus !== 'granted') {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
      }
      if (finalStatus !== 'granted') return;
      const projectId = getEasProjectId();
      const tokenResp = await Notifications.getExpoPushTokenAsync(
        projectId ? { projectId } : undefined
      );
      if (tokenResp?.data) {
        await limsMobileApi.registerPushToken(tokenResp.data, Platform.OS);
        pushTokenRef.current = tokenResp.data;
      }
    } catch {
      // No remote push here (e.g. Expo Go): checkForNewAlerts shows pop-ups while the app is open.
    }
  };

  const loadNotifications = async () => {
    setAlertsLoading(true);
    try {
      const list = await limsMobileApi.getNotifications();
      setNotifications(list);
    } catch (err: any) {
      if (isAuthExpiredError(err)) {
        handleAuthExpired();
      } else {
        Alert.alert('Error', err.message || 'Failed to load alerts');
      }
    } finally {
      setAlertsLoading(false);
    }
  };

  // Quiet background check: refreshes the Alerts tab and pops up alerts that are new on this phone.
  const checkForNewAlerts = async (userId: string) => {
    if (alertCheckRef.current) return;
    alertCheckRef.current = true;
    try {
      const list = await limsMobileApi.getNotifications();
      setNotifications(list);
      const popups = await takeNewPopups(userId, list);
      if (pushTokenRef.current) return;
      for (const popup of popups) {
        await Notifications.scheduleNotificationAsync({
          content: { title: popup.title, body: popup.body, sound: 'default' },
          trigger: Platform.OS === 'android' ? { channelId: 'default' } : null,
        });
      }
    } catch (err: any) {
      if (isAuthExpiredError(err)) handleAuthExpired();
      // Offline: try again at the next check.
    } finally {
      alertCheckRef.current = false;
    }
  };

  // auto = true: background sync of items queued while offline (quiet unless something synced).
  // auto = false: the user tapped Sync Now (all items, always reports the outcome).
  const handleSyncOfflineQueue = async (auto = false) => {
    if (syncInProgressRef.current) return;
    syncInProgressRef.current = true;
    if (!auto) setSyncingQueue(true);
    try {
      const { synced, remaining, failures, resolvedScans, authExpired, stopReason } =
        await flushOfflineQueue({ autoOnly: auto });
      setOfflineQueue(remaining);
      if (authExpired) {
        handleAuthExpired();
        return;
      }
      if (resolvedScans.length > 0) {
        // Show the most recent offline scan so the user can continue with it.
        setScanResult(resolvedScans[resolvedScans.length - 1].result);
        setManualCode(resolvedScans[resolvedScans.length - 1].code);
      }
      const scanNote = resolvedScans.length > 0
        ? ` Offline scan(s) looked up: ${resolvedScans.map((r) => r.result?.sample?.sample_code || r.code).join(', ')}.`
        : '';
      if (auto) {
        if (synced > 0 || failures.length > 0) {
          Alert.alert(
            'Back Online',
            `${synced} offline record(s) synced to LIMS.${scanNote}${failures.length ? ` Not accepted: ${failures[0]}` : ''}`
          );
        }
        return;
      }
      if (synced > 0 && remaining.length === 0 && failures.length === 0) {
        Alert.alert('Synced', `${synced} offline record(s) synced to LIMS.${scanNote}`);
      } else if (remaining.length > 0 || failures.length > 0) {
        Alert.alert(
          synced > 0 ? 'Sync partially complete' : 'Sync failed',
          `${synced} synced; ${remaining.length} remain queued.${scanNote} ${failures[0] || stopReason || ''}`.trim()
        );
      }
    } finally {
      syncInProgressRef.current = false;
      if (!auto) setSyncingQueue(false);
    }
  };

  // Stay signed in across app restarts (like the web session); cleared on Sign Out or expiry.
  useEffect(() => {
    limsMobileApi
      .restoreSession()
      .then((saved) => {
        if (saved) setUser(saved);
      })
      .finally(() => setRestoringSession(false));
  }, []);

  useEffect(() => {
    if (user) {
      registerForPush();
      loadNotifications();
      getOfflineQueue().then(async (q) => {
        setOfflineQueue(q);
      });
    }
  }, [user]);

  // Look for new alerts while the app is open, and at once when it is opened again.
  useEffect(() => {
    if (!user) return;
    const check = () => {
      if (AppState.currentState === 'active') checkForNewAlerts(String(user.id));
    };
    check();
    const timer = setInterval(check, ALERT_CHECK_INTERVAL_MS);
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      clearInterval(timer);
      appStateSub.remove();
    };
  }, [user]);

  // Push notifications: refresh the Alerts list when one arrives, open Alerts when one is tapped.
  useEffect(() => {
    if (!user) return;
    const received = Notifications.addNotificationReceivedListener(() => {
      loadNotifications();
    });
    const tapped = Notifications.addNotificationResponseReceivedListener(() => {
      setActiveTab('ALERTS');
      loadNotifications();
    });
    return () => {
      received.remove();
      tapped.remove();
    };
  }, [user]);

  // Sync automatically once the server is reachable again (Phase 3: offline queueing).
  // Only items queued because of a lost connection are sent automatically.
  const hasAutoSyncItems = offlineQueue.some((t) => t.autoSync);
  useEffect(() => {
    if (!user || !hasAutoSyncItems) return;
    const trySync = async () => {
      if (syncInProgressRef.current) return;
      if (await limsMobileApi.isServerReachable()) {
        await handleSyncOfflineQueue(true);
      }
    };
    trySync();
    const timer = setInterval(trySync, AUTO_SYNC_INTERVAL_MS);
    const appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') trySync();
    });
    return () => {
      clearInterval(timer);
      appStateSub.remove();
    };
  }, [user, hasAutoSyncItems]);

  const handleLogin = async () => {
    if (!email.trim() || !password) {
      Alert.alert('Login Required', 'Enter your LIMS email and password.');
      return;
    }
    setAuthLoading(true);
    try {
      const profile = await limsMobileApi.login(email.trim(), password);
      setUser(profile);
    } catch (err: any) {
      Alert.alert('Login Failed', err.message || 'Invalid credentials or unreachable server.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLookupCode = async (code: string) => {
    const cleaned = code.trim();
    if (!cleaned) return;
    setIsScanningCamera(false);
    setScanResult(null);
    setScanLoading(true);
    try {
      const data = await limsMobileApi.mobileScan(cleaned);
      setScanResult(data);
      setManualCode(cleaned);
    } catch (err: any) {
      if (isAuthExpiredError(err)) {
        handleAuthExpired();
      } else if (isNetworkRequestError(err)) {
        const next = await enqueueOfflineTask({ type: 'SCAN', code: cleaned, sampleCode: cleaned });
        setOfflineQueue(next);
        Alert.alert(
          'Scan Saved Offline',
          `No connection to LIMS. The scan is saved and will be looked up automatically when the connection is back (${next.length} pending).`
        );
      } else {
        Alert.alert('Sample Not Found', err.message || 'No sample matched that QR/barcode.');
      }
    } finally {
      setScanLoading(false);
    }
  };

  const handleConfirmReceipt = async () => {
    if (!scanResult?.sample?.id) return;
    const payload = {
      packaging_condition: packagingCondition,
      moisture_barrier_intact: moistureIntact,
      heat_numbers_verified: heatVerified,
      remarks: receiptRemarks,
    };
    setScanLoading(true);
    try {
      await limsMobileApi.recordReceipt(scanResult.sample.id, payload);
      Alert.alert('Receipt Confirmed', `Sample ${scanResult.sample.sample_code} marked as RECEIVED.`);
      await handleLookupCode(scanResult.sample.sample_code);
    } catch (err: any) {
      if (isAuthExpiredError(err)) {
        handleAuthExpired();
      } else if (isNetworkRequestError(err)) {
        const next = await enqueueOfflineTask({
          type: 'RECEIPT',
          sampleId: scanResult.sample.id,
          sampleCode: scanResult.sample.sample_code,
          payload,
        });
        setOfflineQueue(next);
        Alert.alert('Saved Offline', `No connection to LIMS. Receipt queued for sync (${next.length} pending).`);
      } else {
        Alert.alert('Receipt Failed', err.message || 'The LIMS server rejected the receipt.');
      }
    } finally {
      setScanLoading(false);
    }
  };

  const handleCapturePhoto = async () => {
    if (!scanResult?.sample?.id) return;
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert('Camera Permission', 'Camera access is needed to capture sample photos.');
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      // Smaller file: large uploads over weak Wi-Fi get cut off (Android may switch to mobile data mid-upload).
      quality: 0.4,
      exif: false,
    });
    if (result.canceled || !result.assets?.[0]?.uri) return;

    const caption = `Mobile intake capture (${packagingCondition})`;
    setScanLoading(true);
    try {
      try {
        await limsMobileApi.uploadPhoto(scanResult.sample.id, result.assets[0].uri, caption);
      } catch (firstErr) {
        // One automatic retry when the connection dropped mid-upload.
        if (!isNetworkRequestError(firstErr)) throw firstErr;
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await limsMobileApi.uploadPhoto(scanResult.sample.id, result.assets[0].uri, caption);
      }
      Alert.alert('Photo Uploaded', 'Sample condition photo attached to record.');
      await handleLookupCode(scanResult.sample.sample_code);
    } catch (err: any) {
      if (isAuthExpiredError(err)) {
        handleAuthExpired();
      } else if (isNetworkRequestError(err)) {
        const next = await enqueueOfflineTask({
          type: 'PHOTO',
          sampleId: scanResult.sample.id,
          sampleCode: scanResult.sample.sample_code,
          uri: result.assets[0].uri,
          caption,
        });
        setOfflineQueue(next);
        Alert.alert('Saved Offline', `No connection to LIMS. Photo queued for sync (${next.length} pending).\n\n${err.message || ''}`);
      } else {
        Alert.alert('Photo Upload Failed', err.message || 'The LIMS server rejected the photo.');
      }
    } finally {
      setScanLoading(false);
    }
  };

  if (restoringSession) {
    return (
      <View style={[styles.container, { justifyContent: 'center', alignItems: 'center' }]}>
        <StatusBar style="dark" />
        <ActivityIndicator color="#D75D36" size="large" />
      </View>
    );
  }

  if (!user) {
    return (
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={styles.authContainer} keyboardShouldPersistTaps="handled">
          <View style={styles.authCard}>
            <Text style={styles.brandTag}>DANIELI CORUS • SHOP FLOOR</Text>
            <Text style={styles.title}>Refractory LIMS Mobile</Text>
            <Text style={styles.subtitle}>
              Scan sample QR labels, confirm intake condition, and receive live lab notifications.
            </Text>

            <Text style={styles.label}>Email</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              placeholderTextColor="#94A3B8"
            />

            <Text style={styles.label}>Password</Text>
            <TextInput
              style={styles.input}
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              placeholderTextColor="#94A3B8"
            />

            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={handleLogin}
              disabled={authLoading}
            >
              {authLoading ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>Sign In to LIMS</Text>
              )}
            </TouchableOpacity>
          </View>
          <AppFooter />
        </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  return (
    <View style={styles.container}>
      <StatusBar style="light" />

      <View style={styles.header}>
        <View>
          <Text style={styles.headerBrand}>DANIELI CORUS LIMS</Text>
          <Text style={styles.headerTitle}>Mobile Shop-Floor Scanner</Text>
        </View>
        <Text style={styles.badgeText}>{user.first_name || user.email}</Text>
      </View>

      <View style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'SCAN' && styles.tabBtnActive]}
          onPress={() => setActiveTab('SCAN')}
        >
          <Text style={[styles.tabText, activeTab === 'SCAN' && styles.tabTextActive]}>
            QR Scan
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'ALERTS' && styles.tabBtnActive]}
          onPress={() => {
            setActiveTab('ALERTS');
            loadNotifications();
          }}
        >
          <Text style={[styles.tabText, activeTab === 'ALERTS' && styles.tabTextActive]}>
            Alerts ({unreadCount})
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tabBtn, activeTab === 'ACCOUNT' && styles.tabBtnActive]}
          onPress={() => setActiveTab('ACCOUNT')}
        >
          <Text style={[styles.tabText, activeTab === 'ACCOUNT' && styles.tabTextActive]}>
            Account
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.content}>
        {offlineQueue.length > 0 && (
          <View style={[styles.card, { marginBottom: 14, borderColor: '#F59E0B', backgroundColor: '#FFFBEB' }]}>
            <Text style={styles.sectionTitle}>
              Offline Queue: {offlineQueue.length} pending sync
            </Text>
            <Text style={styles.metaText}>
              Items saved while offline sync automatically when the LIMS server is reachable again. Items the server rejected wait here until you tap Sync Now or discard them.
            </Text>
            <TouchableOpacity
              style={[styles.darkBtn, { marginTop: 10 }]}
              onPress={() => handleSyncOfflineQueue(false)}
              disabled={syncingQueue}
            >
              <Text style={styles.primaryBtnText}>
                {syncingQueue ? 'Syncing...' : 'Sync Now'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={{ alignItems: 'center', paddingVertical: 10 }}
              onPress={() => Alert.alert(
                'Discard pending actions?',
                'These unsynced receipts or photos will be removed from this phone and will not reach LIMS.',
                [
                  { text: 'Keep', style: 'cancel' },
                  {
                    text: 'Discard',
                    style: 'destructive',
                    onPress: async () => {
                      await clearOfflineQueue();
                      setOfflineQueue([]);
                    },
                  },
                ]
              )}
            >
              <Text style={[styles.metaText, { color: '#B91C1C' }]}>Discard pending actions</Text>
            </TouchableOpacity>
          </View>
        )}

        {activeTab === 'SCAN' && (
          <View style={{ gap: 14 }}>
            {isScanningCamera ? (
              <View style={styles.cameraBox}>
                <CameraView
                  style={StyleSheet.absoluteFill}
                  barcodeScannerSettings={{
                    barcodeTypes: ['qr', 'code128', 'code39', 'ean13'],
                  }}
                  onBarcodeScanned={({ data }) => {
                    if (scanLockRef.current) return;
                    scanLockRef.current = true;
                    handleLookupCode(data);
                  }}
                />
                <TouchableOpacity
                  style={styles.cancelCameraBtn}
                  onPress={() => setIsScanningCamera(false)}
                >
                  <Text style={styles.primaryBtnText}>Close Camera</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={async () => {
                  if (!permission?.granted) {
                    const res = await requestPermission();
                    if (!res.granted) {
                      Alert.alert('Permission Denied', 'Camera access is required to scan QR codes.');
                      return;
                    }
                  }
                  scanLockRef.current = false;
                  setIsScanningCamera(true);
                }}
              >
                <Text style={styles.primaryBtnText}>Open Camera QR / Barcode Scanner</Text>
              </TouchableOpacity>
            )}

            <View style={styles.card}>
              <Text style={styles.label}>Or Enter Sample / QR Code Manually</Text>
              <View style={styles.rowGap}>
                <TextInput
                  style={[styles.input, { flex: 1, marginBottom: 0 }]}
                  value={manualCode}
                  onChangeText={setManualCode}
                />
                <TouchableOpacity
                  style={styles.darkBtn}
                  onPress={() => {
                    if (!manualCode.trim()) {
                      Alert.alert('Enter a Code', 'Type the sample code (or QR token) from the label, or use the camera scanner.');
                      return;
                    }
                    handleLookupCode(manualCode);
                  }}
                >
                  <Text style={styles.primaryBtnText}>Lookup</Text>
                </TouchableOpacity>
              </View>
            </View>

            {scanLoading && <ActivityIndicator color="#D75D36" size="large" />}

            {scanResult?.sample && (
              <View style={styles.card}>
                <Text style={styles.sampleCode}>{scanResult.sample.sample_code}</Text>
                <Text style={styles.sampleTitle}>{scanResult.sample.material_name}</Text>
                <Text style={styles.metaText}>
                  Status: {scanResult.sample.status_display} • Vendor: {scanResult.sample.vendor_name}
                </Text>
                <Text style={styles.metaText}>
                  Project: {scanResult.sample.project_code} • Lot: {scanResult.sample.lot_number}
                </Text>
                <Text style={styles.metaText}>
                  Checklist: {scanResult.checklist?.count || 0} tests • Photos: {scanResult.photos_count}
                </Text>
                {scanResult.sample.is_retest && (
                  <Text style={[styles.metaText, { color: '#B45309', fontWeight: '700' }]}>
                    Retest of {scanResult.sample.parent_sample_code || 'original sample'}
                  </Text>
                )}
                {scanResult.receipt?.is_received && (
                  <Text style={styles.metaText}>
                    Received: {scanResult.receipt.packaging_condition}
                    {scanResult.receipt.received_date ? ` • ${String(scanResult.receipt.received_date).slice(0, 10)}` : ''}
                  </Text>
                )}

                <View style={styles.divider} />

                {scanResult.allowed_actions?.includes('upload_photos') && (
                  <TouchableOpacity style={styles.darkBtn} onPress={handleCapturePhoto}>
                    <Text style={styles.primaryBtnText}>Capture Condition Photo</Text>
                  </TouchableOpacity>
                )}

                {scanResult.allowed_actions?.includes('confirm_receipt') && (
                  <View style={{ marginTop: 12, gap: 10 }}>
                    <Text style={styles.sectionTitle}>Confirm Sample Receipt</Text>
                    <View style={styles.rowGap}>
                      {['INTACT', 'DAMAGED', 'WET'].map((cond) => (
                        <TouchableOpacity
                          key={cond}
                          onPress={() => setPackagingCondition(cond)}
                          style={[
                            styles.chip,
                            packagingCondition === cond && styles.chipActive,
                          ]}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              packagingCondition === cond && styles.chipTextActive,
                            ]}
                          >
                            {cond}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                    <View style={styles.switchRow}>
                      <Text style={styles.metaText}>Moisture Barrier Intact</Text>
                      <Switch value={moistureIntact} onValueChange={setMoistureIntact} />
                    </View>
                    <View style={styles.switchRow}>
                      <Text style={styles.metaText}>Heat Numbers Verified</Text>
                      <Switch value={heatVerified} onValueChange={setHeatVerified} />
                    </View>
                    <TextInput
                      style={styles.input}
                      value={receiptRemarks}
                      onChangeText={setReceiptRemarks}
                      placeholder="Intake remarks (optional)"
                    />
                    <TouchableOpacity style={styles.primaryBtn} onPress={handleConfirmReceipt}>
                      <Text style={styles.primaryBtnText}>Confirm Sample Receipt</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}
          </View>
        )}

        {activeTab === 'ALERTS' && (
          <View style={{ gap: 10 }}>
            {alertsLoading && <ActivityIndicator color="#D75D36" />}
            {notifications.length === 0 && !alertsLoading ? (
              <View style={styles.card}>
                <Text style={styles.metaText}>No notifications yet.</Text>
              </View>
            ) : (
              notifications.map((n) => (
                <TouchableOpacity
                  key={n.id}
                  style={[styles.card, !n.is_read && styles.unreadCard]}
                  onPress={async () => {
                    if (!n.is_read) {
                      try {
                        await limsMobileApi.markNotificationRead(n.id);
                        loadNotifications();
                      } catch (err: any) {
                        if (isAuthExpiredError(err)) {
                          handleAuthExpired();
                        } else {
                          Alert.alert('Could not mark as read', err.message || 'Try again when connected.');
                        }
                      }
                    }
                  }}
                >
                  <Text style={styles.alertTitle}>{n.title}</Text>
                  <Text style={styles.metaText}>{n.message}</Text>
                  <Text style={styles.alertMeta}>
                    {n.event_type} • {n.is_read ? 'Read' : 'Tap to mark read'}
                  </Text>
                </TouchableOpacity>
              ))
            )}
          </View>
        )}

        {activeTab === 'ACCOUNT' && (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>
              {user.first_name ? `${user.first_name} ${user.last_name || ''}`.trim() : user.email}
            </Text>
            <Text style={styles.metaText}>{user.email}</Text>
            <TouchableOpacity
              style={[styles.darkBtn, { marginTop: 16 }]}
              onPress={async () => {
                // A shared phone must not keep receiving this user's alerts.
                if (pushTokenRef.current) {
                  await limsMobileApi.unregisterPushToken(pushTokenRef.current).catch(() => {});
                  pushTokenRef.current = '';
                }
                await limsMobileApi.logout().catch(() => {});
                setNotifications([]);
                setUser(null);
              }}
            >
              <Text style={styles.primaryBtnText}>Sign Out</Text>
            </TouchableOpacity>
            <AppFooter />
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const ANDROID_TOP_PAD = Platform.OS === 'android' ? (RNStatusBar.currentHeight || 28) : 44;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  authContainer: { padding: 20, paddingTop: ANDROID_TOP_PAD + 16, justifyContent: 'center', flexGrow: 1 },
  authCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 22,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOpacity: 0.06,
    shadowRadius: 12,
    elevation: 2,
  },
  brandTag: { fontSize: 11, fontWeight: '700', color: '#D75D36', letterSpacing: 1 },
  title: { fontSize: 24, fontWeight: '800', color: '#0F172A', marginTop: 4 },
  subtitle: { fontSize: 13, color: '#475569', marginTop: 6, marginBottom: 20, lineHeight: 19 },
  header: {
    backgroundColor: '#0F172A',
    paddingHorizontal: 16,
    paddingTop: ANDROID_TOP_PAD + 10,
    paddingBottom: 14,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerBrand: { fontSize: 10, fontWeight: '700', color: '#D75D36', letterSpacing: 1 },
  headerTitle: { fontSize: 16, fontWeight: '700', color: '#FFFFFF' },
  badgeText: { color: '#E2E8F0', fontSize: 12, fontWeight: '600' },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderColor: '#E2E8F0',
  },
  tabBtn: { flex: 1, paddingVertical: 12, alignItems: 'center' },
  tabBtnActive: { borderBottomWidth: 2, borderColor: '#D75D36' },
  tabText: { fontSize: 13, fontWeight: '600', color: '#64748B' },
  tabTextActive: { color: '#D75D36' },
  // Extra space at the bottom: on new Android versions the app also draws behind the navigation buttons.
  content: { padding: 16, paddingBottom: 64 },
  footer: { alignItems: 'center', marginTop: 12 },
  footerLinkArea: { paddingVertical: 12, paddingHorizontal: 16 },
  footerLink: { fontSize: 13, fontWeight: '600', color: '#334155', textDecorationLine: 'underline' },
  footerText: { fontSize: 12, color: '#64748B' },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  unreadCard: { borderColor: '#D75D36', backgroundColor: '#FFF7ED' },
  label: { fontSize: 12, fontWeight: '700', color: '#334155', marginBottom: 6 },
  input: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    marginBottom: 14,
  },
  primaryBtn: {
    backgroundColor: '#D75D36',
    borderRadius: 10,
    paddingVertical: 13,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  darkBtn: {
    backgroundColor: '#0F172A',
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  rowGap: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  cameraBox: { height: 280, borderRadius: 12, overflow: 'hidden', position: 'relative' },
  cancelCameraBtn: {
    position: 'absolute',
    bottom: 12,
    alignSelf: 'center',
    backgroundColor: '#0F172A',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
  },
  sampleCode: { fontSize: 13, fontWeight: '700', color: '#D75D36' },
  sampleTitle: { fontSize: 18, fontWeight: '800', color: '#0F172A', marginTop: 2 },
  metaText: { fontSize: 13, color: '#475569', marginTop: 4 },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: '#0F172A' },
  divider: { height: 1, backgroundColor: '#E2E8F0', marginVertical: 12 },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
  },
  chipActive: { backgroundColor: '#0F172A', borderColor: '#0F172A' },
  chipText: { fontSize: 12, fontWeight: '600', color: '#334155' },
  chipTextActive: { color: '#FFFFFF' },
  switchRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  alertTitle: { fontSize: 14, fontWeight: '700', color: '#0F172A' },
  alertMeta: { fontSize: 11, fontWeight: '600', color: '#D75D36', marginTop: 6 },
});
