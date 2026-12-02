import axios from 'axios';
import Order, { IAddressObj } from '../models/order.model';

/**
 * Service to handle Google Address Validation.
 * API Docs: https://developers.google.com/maps/documentation/address-validation/
 */

export interface AddressAssessment {
  isValid: boolean;
  needsReview: boolean;
  validationMessage: string;
  /** Only set when a one-click correction is safe (see assessAddress). */
  suggestedAddress: Record<string, string> | null;
  /**
   * Soft hint (never blocks a label): Google placed the address on one unit of a building with
   * several units, but no unit / apartment number was entered.
   */
  possibleMissingUnit: boolean;
}

const MISSING_LABEL: Record<string, string> = {
  street_number: 'house/street number',
  route: 'street name',
  locality: 'city/suburb',
  administrative_area_level_1: 'state/province',
  postal_code: 'ZIP/postal code',
  country: 'country',
  subpremise: 'apartment/unit number',
};

// Google shortens street types and state names ("Court" -> "Ct", "Western Australia" -> "WA").
// Those are the same address, so they must never count as a "correction".
const STREET_WORDS: Record<string, string> = {
  street: 'st', road: 'rd', avenue: 'ave', av: 'ave', drive: 'dr', court: 'ct', place: 'pl',
  crescent: 'cres', parade: 'pde', highway: 'hwy', lane: 'ln', terrace: 'tce', boulevard: 'blvd',
  close: 'cl', circuit: 'cct', grove: 'gr', square: 'sq', esplanade: 'esp', way: 'way',
  north: 'n', south: 's', east: 'e', west: 'w', unit: '', apartment: '', apt: '', flat: '',
};
const STATE_NAMES: Record<string, string> = {
  'new south wales': 'nsw', victoria: 'vic', queensland: 'qld', 'western australia': 'wa',
  'south australia': 'sa', tasmania: 'tas', 'australian capital territory': 'act', 'northern territory': 'nt',
};
const words = (s?: string) => (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const normStreet = (lines: Array<string | undefined>) =>
  words(lines.filter(Boolean).join(' ')).split(' ').map((w) => (w in STREET_WORDS ? STREET_WORDS[w] : w)).filter(Boolean).join(' ');
const normState = (s?: string) => STATE_NAMES[words(s)] ?? words(s);

/**
 * Decide what the admin sees for one Google result. Pure (no DB, no network) so it is unit tested.
 *
 * The rule the client asked for: a one-click "Suggested fix" is only offered when Google's answer
 * is clean. If the address contains conflicting information (e.g. two different suburbs or
 * postcodes) or Google changed the suburb, the order is flagged for manual review instead, because
 * applying Google's version could make the address less accurate.
 */
export function assessAddress(address: Partial<IAddressObj>, result: any): AddressAssessment {
  const comps: any[] = (result?.address?.addressComponents || []).filter((c: any) => {
    const t = c?.componentName?.text;
    return t && t.toLowerCase() !== 'undefined';
  });
  const verdict = result?.verdict || {};
  const text = (c: any) => String(c.componentName.text);

  const unexpected = comps.filter((c) => c.unexpected);
  const suspicious = comps.filter((c) => c.confirmationLevel === 'UNCONFIRMED_AND_SUSPICIOUS');
  const localities = [...new Set(comps.filter((c) => c.componentType === 'locality').map(text))];
  const postcodes = [...new Set(comps.filter((c) => c.componentType === 'postal_code').map(text))];
  const localityReplaced = comps.find((c) => c.componentType === 'locality' && c.replaced);
  const postcodeReplaced = comps.some((c) => c.componentType === 'postal_code' && c.replaced);
  const missing: string[] = result?.address?.missingComponentTypes || [];
  const hasUnit = comps.some((c) => c.componentType === 'subpremise');
  const googleWantsUnit = !hasUnit && (missing.includes('subpremise') || verdict.possibleNextAction === 'CONFIRM_ADD_SUBPREMISES');

  // Two suburbs or two postcodes in one address: Google cannot know which one is right.
  const conflicting = localities.length > 1 || postcodes.length > 1;

  const messages: string[] = [];
  if (conflicting) {
    const parts = [
      localities.length > 1 ? `suburbs ${localities.map((l) => `"${l}"`).join(' and ')}` : '',
      postcodes.length > 1 ? `postcodes ${postcodes.map((p) => `"${p}"`).join(' and ')}` : '',
    ].filter(Boolean);
    messages.push(`This address contains two different ${parts.join(' and ')}. Please check with the customer which is correct and edit the address manually.`);
  } else if (localityReplaced) {
    messages.push(`The suburb "${address.city || ''}" does not match the street and postcode (Google found "${text(localityReplaced)}"). Please check it manually.`);
  }
  // Out-of-place details that are not already explained by the conflict above.
  const otherUnexpected = conflicting ? unexpected.filter((c) => !['locality', 'postal_code'].includes(c.componentType)) : unexpected;
  if (otherUnexpected.length) {
    messages.push(`The following details seem incorrect or out of place: "${[...new Set(otherUnexpected.map(text))].join(', ')}".`);
  }
  if (suspicious.length && !conflicting) {
    messages.push(`Could not verify: "${[...new Set(suspicious.map(text))].join(', ')}".`);
  }
  if (postcodeReplaced && !conflicting && !localityReplaced) {
    messages.push('The postcode does not match the suburb; the suggested address has the corrected postcode.');
  }
  const missingLabels = missing.map((t) => MISSING_LABEL[t]).filter(Boolean);
  if (missingLabels.length) messages.push(`Please add the missing ${missingLabels.join(', ')}.`);
  else if (googleWantsUnit) messages.push('This address looks like a building with several units, but no apartment/unit number was entered.');

  const needsReview = conflicting || !!localityReplaced || unexpected.length > 0 || suspicious.length > 0
    || postcodeReplaced || missing.length > 0 || googleWantsUnit;

  // A one-click fix is only safe when Google's own answer is unambiguous.
  let suggestedAddress: Record<string, string> | null = null;
  const pa = result?.address?.postalAddress;
  const safeToSuggest = needsReview && pa && !conflicting && !localityReplaced && !unexpected.length && !suspicious.length
    && (pa.addressLines?.length || 0) <= 2;
  if (safeToSuggest) {
    const candidate = {
      street1: pa.addressLines?.[0] || '',
      street2: pa.addressLines?.[1] || '',
      city: pa.locality || '',
      state: pa.administrativeArea || '',
      zip: pa.postalCode || '',
      country: pa.regionCode || '',
    };
    // Only a real correction, never the same address in Google's spelling.
    const isDifferent =
      normStreet([candidate.street1, candidate.street2]) !== normStreet([address.street1, address.street2]) ||
      words(candidate.city) !== words(address.city) ||
      normState(candidate.state) !== normState(address.state) ||
      words(candidate.zip) !== words(address.zip);
    if (isDifferent && candidate.street1) suggestedAddress = candidate;
  }

  const placedOnUnit = verdict.geocodeGranularity === 'SUB_PREMISE' || (result?.geocode?.placeTypes || []).includes('subpremise');
  const possibleMissingUnit = !hasUnit && !googleWantsUnit && placedOnUnit;

  return {
    isValid: !needsReview,
    needsReview,
    validationMessage: messages.join(' ') || 'Address is valid',
    suggestedAddress,
    possibleMissingUnit,
  };
}

export class AddressValidationService {
  /**
   * Validates the given order's shipping address using the Google Address Validation API.
   * If validation is successful, updates the order with the result and saves it.
   */
  public static async validateOrderAddress(orderId: string | any): Promise<void> {
    try {
      const apiKey = process.env.GOOGLE_ADDRESS_VALIDATION_API_KEY;
      if (!apiKey) {
        console.warn('[AddressValidationService] Missing GOOGLE_ADDRESS_VALIDATION_API_KEY in environment variables.');
        return;
      }

      const order = await Order.findById(orderId);
      if (!order) {
        console.warn(`[AddressValidationService] Order ${orderId} not found.`);
        return;
      }

      // Check if already validated
      if (order.addressValidation?.checkedAt) {
        return;
      }

      // Get address to validate
      const address = order.shippingAddressObj;
      if (!address || (!address.street1 && !address.city)) {
        console.warn(`[AddressValidationService] Order ${orderId} has no valid shippingAddressObj to validate.`);
        return;
      }

      const payload = {
        address: {
          regionCode: address.country || 'AU', // Default to Australia if missing
          locality: address.city,
          administrativeArea: address.state,
          postalCode: address.zip,
          addressLines: [address.street1, address.street2].filter(Boolean) as string[],
        }
      };

      const response = await axios.post(
        `https://addressvalidation.googleapis.com/v1:validateAddress?key=${apiKey}`,
        payload
      );

      const result = response.data?.result;
      if (!result) {
        throw new Error('No result returned from Google Address Validation API.');
      }

      const assessment = assessAddress(address, result);

      // The customer's address is not written to the logs (personal data); the order holds the details.
      console.log(`[AddressValidationService] Order ${orderId}: needsReview=${assessment.needsReview}` +
        ` possibleMissingUnit=${assessment.possibleMissingUnit} nextAction=${result.verdict?.possibleNextAction || '-'}`);

      order.addressValidation = {
        ...assessment,
        suggestedAddress: assessment.suggestedAddress || undefined,
        googleResponse: result,
        checkedAt: new Date()
      };

      await order.save({ validateBeforeSave: false });

    } catch (error: any) {
      console.error(`[AddressValidationService] Error validating address for Order ${orderId}:`, error?.response?.data || error.message);

      const isBadRequest = error?.response?.status === 400;
      const errorMessage = error?.response?.data?.error?.message || 'Validation API failed or was unreachable';

      // Update order to indicate validation failed (so we don't try again repeatedly)
      try {
        const order = await Order.findById(orderId);
        if (order) {
          order.addressValidation = {
            isValid: false,
            needsReview: isBadRequest, // If it's a 400 bad request, it's an invalid address so it needs review
            validationMessage: isBadRequest ? `Invalid Address: ${errorMessage}` : 'Validation API failed or was unreachable',
            checkedAt: new Date()
          };
          await order.save({ validateBeforeSave: false });
        }
      } catch (innerError) {
        console.error(`[AddressValidationService] Failed to mark order ${orderId} as failed validation.`, innerError);
      }
    }
  }
}

export default AddressValidationService;
