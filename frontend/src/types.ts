export interface User {
  id: string;
  username: string;
  email: string;
  name: string;
  organisation?: string;
  phone?: string;
  role: 'admin' | 'controller' | 'booker';
  contact_preference: 'email' | 'notification' | 'both';
  created_at: string;
}

export interface Facility {
  id: number;
  name: string;
  description?: string;
  type: 'room' | 'equipment' | 'service';
  capacity?: number;
  is_whole_hall: boolean;
  active: boolean;
  color?: string;
}

export interface TimeSlot {
  id: number;
  name: string;
  start_time: string;
  duration_slots: number;
}

export interface Booking {
  id: number;
  facility_id: number;
  facility_name: string;
  booker_id: string;
  booker_name: string;
  booker_email: string;
  booker_organisation?: string;
  organisation?: string;
  batch_id?: string;
  date: string;
  end_date?: string | null;
  ref?: number;
  slot_id?: number | null;
  slot_name?: string | null;
  all_day?: boolean;
  start_time: string;
  duration_slots: number;
  end_time: string;
  status: 'pending' | 'approved' | 'denied' | 'cancellation_pending' | 'cancelled';
  notes?: string;
  controller_id?: string;
  controller_name?: string;
  controller_notes?: string;
  created_at: string;
  updated_at: string;
}

export interface RegistrationRequest {
  id: number;
  name: string;
  email: string;
  phone?: string;
  organisation?: string;
  notes?: string;
  status: 'pending' | 'approved' | 'denied';
  reviewed_by?: string;
  denial_reason?: string;
  created_at: string;
  updated_at: string;
}

export interface AppNotification {
  id: number;
  booking_id?: number;
  message: string;
  type: string;
  read: boolean;
  created_at: string;
  booking_date?: string;
  booking_start_time?: string;
  facility_name?: string;
}
