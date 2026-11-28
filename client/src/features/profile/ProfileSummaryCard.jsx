import { useRef, useState } from 'react';
import { Building2, Briefcase, CalendarDays, Camera } from 'lucide-react';
import { Card } from '../../components/Card.jsx';
import { Badge } from '../../components/Badge.jsx';
import { Avatar } from '../../components/Avatar.jsx';
import { formatDate, isNotProvided } from '../../utils/formatters.js';
import { uploadMyProfilePicture } from '../../services/employeeService.js';
import { getErrorMessage } from '../../services/apiClient.js';
import { useToast } from '../../hooks/useToast.js';
import { MAX_PROFILE_PHOTO_BYTES, MAX_PROFILE_PHOTO_LABEL, PROFILE_PICTURE_TYPES } from '../../utils/uploadLimits.js';

/**
 * `onPhotoUpdated(employee)`: when given, the employee can replace their own photo
 * (e.g. an old picture that no longer loads shows initials until replaced).
 */
export function ProfileSummaryCard({ profile, onPhotoUpdated }) {
  const toast = useToast();
  const fileInput = useRef(null);
  const [uploading, setUploading] = useState(false);

  const onFileChosen = async (e) => {
    const selected = e.target.files?.[0];
    e.target.value = '';
    if (!selected) return;
    if (!PROFILE_PICTURE_TYPES.includes(selected.type)) {
      toast.error('Profile picture must be a JPG, PNG, or WEBP image.');
      return;
    }
    if (selected.size > MAX_PROFILE_PHOTO_BYTES) {
      toast.error(`Profile picture must be ${MAX_PROFILE_PHOTO_LABEL} or smaller.`);
      return;
    }
    setUploading(true);
    try {
      const updated = await uploadMyProfilePicture(selected);
      onPhotoUpdated?.(updated);
      toast.success('Profile picture updated.');
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not update your profile picture.'));
    } finally {
      setUploading(false);
    }
  };

  const notProvidedBadge = (
    <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-slate-100 text-slate-500 border border-slate-200/80">
      Not Provided
    </span>
  );

  return (
    <Card>
      <div className="flex flex-col sm:flex-row sm:items-center gap-5">
        <div className="relative shrink-0 self-start">
          <Avatar
            src={profile.profileImage || profile.avatarUrl}
            firstName={profile.firstName}
            lastName={profile.lastName}
            size="w-20 h-20 sm:w-24 sm:h-24"
            textSize="text-3xl"
            className="border-2 border-brand-200/80 shadow-sm"
          />
          {onPhotoUpdated && (
            <>
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={uploading}
                aria-label="Change profile picture"
                title="Change profile picture"
                className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-white border border-slate-200 shadow-sm flex items-center justify-center text-slate-600 hover:text-brand-700 hover:border-brand-300 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <Camera className={`w-4 h-4 ${uploading ? 'animate-pulse' : ''}`} aria-hidden="true" />
              </button>
              <input ref={fileInput} type="file" accept={PROFILE_PICTURE_TYPES.join(',')} className="hidden" onChange={onFileChosen} />
            </>
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
              {`${profile.firstName} ${profile.lastName || ''}`.trim()}
            </h2>
            <Badge color={profile.status === 'ACTIVE' ? 'green' : 'slate'}>{profile.status}</Badge>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-base text-slate-500 font-semibold mt-1">
            <span>{isNotProvided(profile.designation) ? notProvidedBadge : profile.designation}</span>
            <span className="text-slate-300">•</span>
            <span>{isNotProvided(profile.employeeCode) ? notProvidedBadge : profile.employeeCode}</span>
          </div>

          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 mt-4 text-sm text-slate-600 font-medium">
            <span className="flex items-center gap-1.5">
              <Building2 size={16} className="text-brand-700" />
              {isNotProvided(profile.departmentId?.name) ? notProvidedBadge : profile.departmentId?.name}
            </span>
            <span className="flex items-center gap-1.5">
              <Briefcase size={16} className="text-brand-700" />
              {isNotProvided(profile.employmentType) ? notProvidedBadge : profile.employmentType?.replace('_', ' ')}
            </span>
            <span className="flex items-center gap-1.5">
              <CalendarDays size={16} className="text-brand-700" />
              Joined {formatDate(profile.joiningDate)}
            </span>
          </div>
        </div>
      </div>
    </Card>
  );
}
