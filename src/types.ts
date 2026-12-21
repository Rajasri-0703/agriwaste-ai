export type UserRole = 'farmer' | 'factory';

export type OrderStatus =
  | 'created'
  | 'accepted'
  | 'rejected'
  | 'driver_assigned'
  | 'on_the_way'
  | 'arrived'
  | 'picked_up'
  | 'completed'
  | 'cancelled';

export interface WasteType {
  id: number;
  slug: string;
  name_en: string;
  name_te: string;
  is_active: number;
}

export interface FarmerProfile {
  village: string;
  district: string;
  state: string;
  lat: number | null;
  lng: number | null;
}

export interface FactoryProfile {
  id: number;
  company_name: string;
  owner_name: string;
  phone: string;
  address: string;
  district: string;
  state: string;
  lat: number;
  lng: number;
  acceptedWasteTypes: WasteType[];
  created_at?: string;
}

export interface AuthUser {
  id: number;
  role: UserRole;
  name: string;
  phone: string;
  created_at: string;
  farmerProfile?: FarmerProfile;
  factoryProfile?: FactoryProfile | null;
}

export interface WasteListing {
  id: number;
  farmer_user_id: number;
  waste_type_id: number;
  waste_slug: string;
  waste_name_en: string;
  waste_name_te: string;
  image_path: string;
  ai_identified_type: string;
  ai_visible_condition: string;
  quantity: number;
  unit: string;
  expected_price: number;
  village: string;
  district: string;
  state: string;
  lat: number;
  lng: number;
  availability_date: string;
  description: string;
  status: 'open' | 'ordered' | 'closed';
  created_at: string;
}

export interface TrackingPoint {
  lat: number;
  lng: number;
  accuracy: number | null;
  recorded_at: string;
}

export interface OrderHistoryItem {
  id: number;
  status: string;
  note: string;
  created_at: string;
}

export interface OrderItem {
  id: number;
  listing_id: number | null;
  farmer_user_id: number;
  factory_id: number;
  waste_type_id: number;
  waste_slug: string;
  waste_name_en: string;
  waste_name_te: string;
  image_path: string;
  ai_visible_condition: string;
  quantity: number;
  unit: string;
  farmer_price: number;
  village: string;
  district: string;
  state: string;
  pickup_lat: number;
  pickup_lng: number;
  availability_date: string;
  description: string;
  pickup_note: string;
  status: OrderStatus;
  farmer_confirmed: number;
  factory_confirmed: number;
  created_at: string;
  updated_at: string;
  farmer_name: string;
  farmer_phone: string;
  factory_name: string;
  factory_owner_name: string;
  factory_phone: string;
  factory_address: string;
  factory_district: string;
  factory_state: string;
  factory_lat: number;
  factory_lng: number;
  history: OrderHistoryItem[];
  latestLocation: TrackingPoint | null;
}

export interface AiIdentifyResponse {
  configured: boolean;
  imagePath?: string;
  wasteTypeSlug?: string;
  wasteTypeName?: string;
  isAgriculturalWaste?: boolean;
  visibleCondition?: string;
  visibleContamination?: string;
  disclaimer?: string;
  error?: string;
}
