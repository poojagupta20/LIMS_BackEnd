import React, { useEffect, useState } from 'react';
import {
  SafeAreaView,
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
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import * as Notifications from 'expo-notifications';
import { limsMobileApi } from './src/api/limsClient';
import {
  OfflineTask,
  enqueueOfflineTask,
  flushOfflineQueue,
  getOfflineQueue,
} from './src/utils/offlineQueue';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
  }),
});

type TabKey = 'SCAN' | 'ALERTS' | 'ACCOUNT';

export default function App() {
  const [user, setUser] = useState<any>(null);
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

  const registerForPush = async () => {
    try {
      const { status: existingStatus } = await Notifications.getPermissionsAsync();
      let finalStatus = existingStatus;
      if (existingStatus !== 'granted') {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
      }
      if (finalStatus !== 'granted') return;
      const tokenResp = await Notifications.getExpoPushTokenAsync();
      if (tokenResp?.data) {
        await limsMobileApi.registerPushToken(tokenResp.data, Platform.OS);
      }
    } catch {
      // Push token registration is best-effort on dev/emulator builds
    }
  };

  const loadNotifications = async () => {
    setAlertsLoading(true);
    try {
      const list = await limsMobileApi.getNotifications();
      setNotifications(list);
    } catch (err: any) {
      Alert.alert('Error', err.message || 'Failed to load alerts');
    } finally {
      setAlertsLoading(false);
    }
  };

  const handleSyncOfflineQueue = async () => {
    setSyncingQueue(true);
    try {
      const { synced, remaining } = await flushOfflineQueue();
      setOfflineQueue(remaining);
      if (synced > 0) {
        Alert.alert('Synced', `${synced} offline record(s) synced to LIMS.`);
      }
    } finally {
      setSyncingQueue(false);
    }
  };

  useEffect(() => {
    if (user) {
      registerForPush();
      loadNotifications();
      getOfflineQueue().then(async (q) => {
        setOfflineQueue(q);
        if (q.length > 0) {
          const { remaining } = await flushOfflineQueue();
          setOfflineQueue(remaining);
        }
      });
    }
  }, [user]);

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
    setScanLoading(true);
    try {
      const data = await limsMobileApi.mobileScan(cleaned);
      setScanResult(data);
      setManualCode(cleaned);
    } catch (err: any) {
      Alert.alert('Sample Not Found', err.message || 'No sample matched that QR/barcode.');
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
      const next = await enqueueOfflineTask({
        type: 'RECEIPT',
        sampleId: scanResult.sample.id,
        sampleCode: scanResult.sample.sample_code,
        payload,
      });
      setOfflineQueue(next);
      Alert.alert(
        'Saved Offline',
        `Network unavailable (${err.message || 'offline'}). Receipt queued for sync (${next.length} pending).`
      );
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
      quality: 0.7,
    });
    if (result.canceled || !result.assets?.[0]?.uri) return;

    const caption = `Mobile intake capture (${packagingCondition})`;
    setScanLoading(true);
    try {
      await limsMobileApi.uploadPhoto(
        scanResult.sample.id,
        result.assets[0].uri,
        caption
      );
      Alert.alert('Photo Uploaded', 'Sample condition photo attached to record.');
      await handleLookupCode(scanResult.sample.sample_code);
    } catch (err: any) {
      const next = await enqueueOfflineTask({
        type: 'PHOTO',
        sampleId: scanResult.sample.id,
        sampleCode: scanResult.sample.sample_code,
        uri: result.assets[0].uri,
        caption,
      });
      setOfflineQueue(next);
      Alert.alert(
        'Saved Offline',
        `Network unavailable (${err.message || 'offline'}). Photo queued for sync (${next.length} pending).`
      );
    } finally {
      setScanLoading(false);
    }
  };

  if (!user) {
    return (
      <SafeAreaView style={styles.container}>
        <StatusBar style="dark" />
        <ScrollView contentContainerStyle={styles.authContainer}>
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
            keyboardType="email-address"
            placeholder="technician@danielicorus.com"
          />

          <Text style={styles.label}>Password</Text>
          <TextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            placeholder="••••••••"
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
        </ScrollView>
      </SafeAreaView>
    );
  }

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="dark" />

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
              Queued scans/photos will upload automatically once network is available.
            </Text>
            <TouchableOpacity
              style={[styles.darkBtn, { marginTop: 10 }]}
              onPress={handleSyncOfflineQueue}
              disabled={syncingQueue}
            >
              <Text style={styles.primaryBtnText}>
                {syncingQueue ? 'Syncing...' : 'Sync Now'}
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {activeTab === 'SCAN' && (
          <View style={{ gap: 14 }}>
            {isScanningCamera ? (
              <View style={styles.cameraBox}>
                <CameraView
                  style={StyleSheet.absoluteFillObject}
                  barcodeScannerSettings={{
                    barcodeTypes: ['qr', 'code128', 'code39', 'ean13'],
                  }}
                  onBarcodeScanned={({ data }) => handleLookupCode(data)}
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
                  placeholder="SMP-2026-142 or QR token"
                />
                <TouchableOpacity
                  style={styles.darkBtn}
                  onPress={() => handleLookupCode(manualCode)}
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

                <View style={styles.divider} />

                <TouchableOpacity style={styles.darkBtn} onPress={handleCapturePhoto}>
                  <Text style={styles.primaryBtnText}>Capture Condition Photo</Text>
                </TouchableOpacity>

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
                      await limsMobileApi.markNotificationRead(n.id);
                      loadNotifications();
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
                await limsMobileApi.logout().catch(() => {});
                setUser(null);
              }}
            >
              <Text style={styles.primaryBtnText}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F8FAFC' },
  authContainer: { padding: 24, justifyContent: 'center', flexGrow: 1 },
  brandTag: { fontSize: 11, fontWeight: '700', color: '#D75D36', letterSpacing: 1 },
  title: { fontSize: 26, fontWeight: '800', color: '#0F172A', marginTop: 4 },
  subtitle: { fontSize: 14, color: '#475569', marginTop: 6, marginBottom: 24 },
  header: {
    backgroundColor: '#0F172A',
    paddingHorizontal: 16,
    paddingVertical: 14,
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
  content: { padding: 16 },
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
