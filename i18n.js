// A fixed small dictionary for the Indian sample. No translation service.
// A real city would call a translation service here.
export const ENGLISH = {
  "कचरा उठाना बाकी है": "Garbage has not been collected",
  "कचरा उचललेला नाही": "Garbage has not been collected",
  "स्ट्रीट लाइट जल नहीं रही": "Street light is not working",
  "स्ट्रीट लाइट चालू नाही": "Street light is not working",
  "पानी की पाइपलाइन टूटी है": "Water pipeline is broken",
  "पाण्याची पाईप फुटली आहे": "Water pipeline is broken",
  "नाला बह रहा है": "Drain is overflowing",
  "गटार ओसंडून वाहत आहे": "Drain is overflowing",
  "सड़क में गड्ढा है": "There is a pothole in the road",
  "रस्त्यात खड्डा आहे": "There is a pothole in the road",
  "कूड़ा डाला गया है": "Waste has been dumped",
  "कचरा टाकलेला आहे": "Waste has been dumped",
};

export function englishFor(text) {
  return ENGLISH[String(text || "").trim()] || "";
}
