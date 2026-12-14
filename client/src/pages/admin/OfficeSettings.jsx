import { useEffect, useState } from 'react';
import { Save, LocateFixed, MapPin, Wifi, AlertTriangle } from 'lucide-react';
import { Card, CardHeader } from '../../components/Card.jsx';
import { Input, Select } from '../../components/Input.jsx';
import { Button } from '../../components/Button.jsx';
import { Loader } from '../../components/Loader.jsx';
import * as settingsService from '../../services/settingsService.js';
import { useToast } from '../../hooks/useToast.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useGeolocation, LOCATION_STATUS } from '../../hooks/useGeolocation.js';
import { EmailDeliveryCard } from './EmailDeliveryCard.jsx';
import { AttendancePolicyCard } from '../../features/settings/AttendancePolicyCard.jsx';

export function OfficeSettings() {
  const toast = useToast();
  const geolocation = useGeolocation();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState(null);
  const [pendingLocation, setPendingLocation] = useState(null);
  const [savedMode, setSavedMode] = useState('GPS');
  const [diagnostics, setDiagnostics] = useState(null);
  const [checkingNetwork, setCheckingNetwork] = useState(false);

  useEffect(() => {
    settingsService
      .getOfficeSettings()
      .then((data) => {
        setForm({ ...data, attendanceVerificationMode: data.attendanceVerificationMode || 'GPS' });
        setSavedMode(data.attendanceVerificationMode || 'GPS');
      })
      .catch((err) => toast.error(getErrorMessage(err)))
      .finally(() => setLoading(false));
  }, [toast]);

  const handleChange = (field) => (e) => {
    const value = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm((f) => ({ ...f, [field]: value }));
  };

  const handleUseCurrentLocation = async () => {
    try {
      const coords = await geolocation.request();
      setPendingLocation(coords);
    } catch {
      // Error state is already reflected via geolocation.status/errorMessage.
    }
  };

  const applyPendingLocation = () => {
    setForm((f) => ({ ...f, latitude: pendingLocation.latitude, longitude: pendingLocation.longitude }));
    setPendingLocation(null);
    toast.info('Coordinates applied. Review and click Save Settings to confirm.');
  };

  const handleCheckNetwork = async () => {
    setCheckingNetwork(true);
    try {
      setDiagnostics(await settingsService.getAttendanceNetworkDiagnostics());
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setCheckingNetwork(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const payload = {
        ...form,
        latitude: Number(form.latitude),
        longitude: Number(form.longitude),
        attendanceRadius: Number(form.attendanceRadius),
        breakDurationMinutes: Number(form.breakDurationMinutes),
        lateThresholdMinutes: Number(form.lateThresholdMinutes),
        halfDayThresholdMinutes: Number(form.halfDayThresholdMinutes),
      };
      delete payload._id;
      delete payload.createdAt;
      delete payload.updatedAt;
      delete payload.__v;
      delete payload.updatedBy;
      const updated = await settingsService.updateOfficeSettings(payload);
      setForm({ ...updated, attendanceVerificationMode: updated.attendanceVerificationMode || 'GPS' });
      setSavedMode(updated.attendanceVerificationMode || 'GPS');
      toast.success('Office settings updated successfully.');
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading || !form) return <Loader />;

  return (
    <div className="max-w-2xl space-y-6">
      <div className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3">
        The office coordinates below are provisional and can be updated at any time. Changing them immediately affects
        where employees are allowed to check in and check out.
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        <Card padded={false} className="p-5">
          <CardHeader title="Attendance Verification" subtitle="How office check-in and check-out are verified" />
          <div className="space-y-4">
            <Select label="Verification Method" value={form.attendanceVerificationMode} onChange={handleChange('attendanceVerificationMode')}>
              <option value="GPS">GPS / Location-Based</option>
              <option value="WIFI">Company Wi-Fi / Public IP-Based</option>
            </Select>
            <ul className="text-sm text-slate-600 space-y-1.5 list-disc pl-5">
              <li>
                <span className="font-semibold text-slate-800">GPS:</span> employees share their location and must be within the attendance radius below.
              </li>
              <li>
                <span className="font-semibold text-slate-800">Company Wi-Fi:</span> no location is used; the server only accepts check-in/check-out
                coming from the company&apos;s internet connection (its public IP, configured on the server).
              </li>
              <li>Work From Home employees are never required to be at the office or on its network.</li>
            </ul>

            {form.attendanceVerificationMode !== savedMode && (
              <div className="flex items-start gap-2 text-sm font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3">
                <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <span>
                  This applies to all employees as soon as you save. Switching to Company Wi-Fi means office staff can only check in and out from the
                  company network.
                </span>
              </div>
            )}

            <div className="border-t border-slate-100 pt-4 space-y-3">
              <Button type="button" variant="outline" icon={Wifi} onClick={handleCheckNetwork} loading={checkingNetwork}>
                Check This Device&apos;s Network
              </Button>
              <p className="text-xs text-slate-500">
                Run this from a device on the office Wi-Fi before enabling Company Wi-Fi mode, to confirm the server recognises the office network.
              </p>
              {diagnostics && (
                <div className={`rounded-lg border p-3.5 text-sm space-y-1 ${diagnostics.detectedIpAllowed ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>
                  <p className="font-semibold">
                    {diagnostics.detectedIpAllowed ? 'This device is on the company network.' : 'This device is NOT recognised as the company network.'}
                  </p>
                  <p>
                    Detected public IP: <span className="font-mono">{diagnostics.detectedIp || 'unknown'}</span>
                  </p>
                  <p>
                    Server network list: {diagnostics.allowlist.configured ? `${diagnostics.allowlist.entryCount} entr${diagnostics.allowlist.entryCount === 1 ? 'y' : 'ies'} configured` : 'not configured'}
                  </p>
                  {diagnostics.allowlist.errors.map((err) => (
                    <p key={err} className="text-red-700">
                      {err}
                    </p>
                  ))}
                </div>
              )}
            </div>
          </div>
        </Card>
        <Card padded={false} className="p-5">
          <CardHeader title="Office Location" subtitle="Used for location-based attendance verification" />
          <div className="space-y-4">
            <Input label="Office Name" value={form.officeName} onChange={handleChange('officeName')} required />
            <div className="grid grid-cols-2 gap-3">
              <Input label="Latitude" type="number" step="any" value={form.latitude} onChange={handleChange('latitude')} required />
              <Input label="Longitude" type="number" step="any" value={form.longitude} onChange={handleChange('longitude')} required />
            </div>
            <Input
              label="Attendance Radius (meters)"
              type="number"
              min={10}
              value={form.attendanceRadius}
              onChange={handleChange('attendanceRadius')}
              hint="Employees must be within this distance from the office to check in or out."
              required
            />

            <Button type="button" variant="outline" icon={LocateFixed} onClick={handleUseCurrentLocation} loading={geolocation.status === LOCATION_STATUS.CHECKING_LOCATION}>
              Use My Current Location
            </Button>

            {geolocation.errorMessage && <p className="text-sm text-red-600">{geolocation.errorMessage}</p>}

            {pendingLocation && (
              <div className="flex items-start gap-3 bg-brand-50 border border-brand-200 rounded-lg p-3.5">
                <MapPin size={18} className="text-brand-700 mt-0.5 shrink-0" />
                <div className="flex-1">
                  <p className="text-sm font-medium text-brand-900">Detected coordinates</p>
                  <p className="text-sm text-brand-800">
                    Lat {pendingLocation.latitude.toFixed(6)}, Lng {pendingLocation.longitude.toFixed(6)}
                  </p>
                  <p className="text-xs text-brand-700 mt-1">Review before applying — this does not save automatically.</p>
                  <div className="flex gap-2 mt-2.5">
                    <Button type="button" size="sm" onClick={applyPendingLocation}>
                      Use These Coordinates
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setPendingLocation(null)}>
                      Discard
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </Card>

        <Card padded={false} className="p-5">
          <CardHeader title="Working Hours" subtitle="Applied for late and overtime calculations" />
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <Input label="Working Start Time" type="time" value={form.workingStartTime} onChange={handleChange('workingStartTime')} required />
              <Input label="Working End Time" type="time" value={form.workingEndTime} onChange={handleChange('workingEndTime')} required />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Break Duration (minutes)" type="number" min={0} value={form.breakDurationMinutes} onChange={handleChange('breakDurationMinutes')} required />
              <Select label="Timezone" value={form.timezone} onChange={handleChange('timezone')}>
                <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Late Threshold (minutes)" type="number" min={0} value={form.lateThresholdMinutes} onChange={handleChange('lateThresholdMinutes')} />
              <Input label="Half Day Threshold (minutes)" type="number" min={0} value={form.halfDayThresholdMinutes} onChange={handleChange('halfDayThresholdMinutes')} />
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={form.overtimeEnabled} onChange={handleChange('overtimeEnabled')} className="rounded border-slate-300" />
              Enable overtime tracking
            </label>
          </div>
        </Card>

        <div className="flex justify-end">
          <Button type="submit" size="lg" icon={Save} loading={saving}>
            Save Settings
          </Button>
        </div>
      </form>

      <AttendancePolicyCard policy={form.attendancePolicy} />

      <EmailDeliveryCard />
    </div>
  );
}
