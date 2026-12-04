import { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import api, { getWsUrl } from '../../utils/api';
import toast from 'react-hot-toast';
import { Calendar, Clock, Filter, Search, Star, Stethoscope, User } from 'lucide-react';

export default function BookOPD() {
    const [doctors, setDoctors] = useState([]);
    const [filtered, setFiltered] = useState([]);
    const [search, setSearch] = useState('');
    const [selectedDoc, setSelectedDoc] = useState(null);
    const [form, setForm] = useState({
        doctor_id: '', appointment_date: '', appointment_time: '',
        reason: '', is_emergency: false, is_maternity: false,
    });
    const [loading, setLoading] = useState(false);
    const [booking, setBooking] = useState(false);
    const [bookedSlots, setBookedSlots] = useState([]);
    const [booked, setBooked] = useState(null);
    const [rescheduleId, setRescheduleId] = useState(null);
    const { user } = useAuth();

    useEffect(() => { loadDoctors(); }, []);
    useEffect(() => {
        setFiltered(doctors.filter(d =>
            (d.full_name || '').toLowerCase().includes(search.toLowerCase()) ||
            (d.specialization || '').toLowerCase().includes(search.toLowerCase())
        ));
    }, [search, doctors]);

    // Auto-select doctor and date from URL (for Reschedule)
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        const docId = params.get('doctor_id');
        const rId = params.get('reschedule_id');
        if (rId) setRescheduleId(rId);

        if (docId && doctors.length > 0) {
            const doc = doctors.find(d => d.id === docId);
            if (doc) selectDoctor(doc);
        }
    }, [doctors]);

    // Track real-time changes
    useEffect(() => {
        const wsUrl = getWsUrl(user?.id || 'live_booker');
        let ws;
        let reconnectTimer;
        let isCleaningUp = false;

        const connectWS = () => {
            ws = new WebSocket(wsUrl);
            ws.onmessage = (event) => {
                try {
                    const data = JSON.parse(event.data);
                    if (data.type === 'UPDATE_DASHBOARD') {
                        if (selectedDoc && form.appointment_date) {
                            fetchBookedSlots(selectedDoc.id, form.appointment_date);
                        }
                    }
                } catch (err) { }
            };
            ws.onclose = () => {
                if (!isCleaningUp) reconnectTimer = setTimeout(connectWS, 3000);
            };
        };
        connectWS();

        // Also add a fallback poll every 5 seconds to ensure slots are accurate
        let pollInterval;
        if (selectedDoc && form.appointment_date) {
            pollInterval = setInterval(() => {
                fetchBookedSlots(selectedDoc.id, form.appointment_date);
            }, 5000);
        }

        return () => {
            isCleaningUp = true;
            clearTimeout(reconnectTimer);
            if (ws) ws.close();
            if (pollInterval) clearInterval(pollInterval);
        };
    }, [selectedDoc, form.appointment_date, user?.id]);

    const fetchBookedSlots = async (docId, dateStr) => {
        try {
            const res = await api.get(`/patient/doctors/${docId}/booked-slots?date=${dateStr}&_t=${Date.now()}`);
            setBookedSlots(res.data.bookedTimes || []);
        } catch (e) { console.error('Failed to fetch booked slots', e); }
    };

    useEffect(() => {
        if (selectedDoc && form.appointment_date) {
            setForm(f => ({ ...f, appointment_time: '' })); // clear selected time if date changes
            fetchBookedSlots(selectedDoc.id, form.appointment_date).then(() => {
                // Auto-switch to tomorrow if today is full
                const today = new Date().toISOString().split('T')[0];
                if (form.appointment_date === today) {
                    const slots = generateSlots();
                    if (slots.morning.length === 0 && slots.evening.length === 0) {
                        const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];
                        setForm(f => ({ ...f, appointment_date: tomorrow }));
                        // We don't need to toast here, the message noSlotsToday will handle the hint
                    }
                }
            });
        }
    }, [selectedDoc, form.appointment_date]);

    const loadDoctors = async () => {
        setLoading(true);
        try {
            const res = await api.get('/patient/doctors');
            const availableDoctors = res.data.doctors.filter(d => d.is_available);
            setDoctors(availableDoctors);
            setFiltered(availableDoctors);
        } catch (err) {
            console.error(err);
        } finally {
            setLoading(false);
        }
    };

    const selectDoctor = (doc) => {
        setSelectedDoc(doc);
        setForm(f => ({ ...f, doctor_id: doc.id, appointment_time: '' }));
    };

    const submit = async (e) => {
        e.preventDefault();
        if (!form.doctor_id || !form.appointment_date || !form.appointment_time)
            return toast.error('Doctor, date and time are required');

        if (!form.reason || form.reason.trim() === '')
            return toast.error('Reason for visit is required');

        if (bookedSlots.includes(form.appointment_time)) {
            return toast.error('Doctor is not available at this time. Slot just booked.');
        }

        setBooking(true);
        try {
            if (rescheduleId) {
                const startTimeUTC = new Date(`${form.appointment_date} ${form.appointment_time}`).toISOString();
                const res = await api.post(`/patient/appointments/${rescheduleId}/reschedule`, {
                    ...form,
                    start_time_utc: startTimeUTC
                });
                setBooked(res.data.appointment);
                toast.success('Appointment Rescheduled Successfully. No additional payment required.');
            } else {
                const res = await api.post('/patient/appointments', form);
                setBooked(res.data.appointment);
                toast.success('Appointment booked! Confirmation email sent 📧');
            }
        } catch (e) {
            if (e.response?.status === 409) {
                toast.error(e.response?.data?.message || 'Slot already taken! Retrieving fresh slots...');
                fetchBookedSlots(form.doctor_id, form.appointment_date); // reload instantly
            } else {
                toast.error(e.response?.data?.message || 'Booking failed');
            }
        } finally {
            setBooking(false);
        }
    };

    const generateSlots = () => {
        if (!selectedDoc || !form.appointment_date) return { morning: [], evening: [] };

        const dateObj = new Date(form.appointment_date);
        const dayOfWeek = dateObj.getDay(); // 0 is Sunday
        const schedulesForDay = (selectedDoc.schedule || []).filter(s => s.day_of_week === dayOfWeek);

        if (schedulesForDay.length === 0) return { morning: [], evening: [] };

        const slots = { morning: [], evening: [] };

        // Determine current IST time bounds for past-slot filtering
        const now = new Date();
        const istOffset = 5.5 * 60 * 60 * 1000;
        const nowIST = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + istOffset);

        const isToday = nowIST.toISOString().split('T')[0] === form.appointment_date;

        schedulesForDay.forEach(schedule => {
            // Slot duration: defaults to 10 mins for high throughput city traffic
            const SLOT_INTERVAL_MINS = schedule.slot_duration_minutes || 10;

            let [startH, startM] = schedule.start_time.split(':').map(Number);
            let [endH, endM] = schedule.end_time.split(':').map(Number);

            let current = new Date();
            current.setHours(startH, startM, 0, 0);

            let end = new Date();
            end.setHours(endH, endM, 0, 0);

            while (current < end) {
                let h = current.getHours();
                let m = current.getMinutes();
                let ampm = h >= 12 ? 'PM' : 'AM';
                let displayH = h % 12 || 12;
                let displayM = m.toString().padStart(2, '0');
                let displayHStr = displayH.toString().padStart(2, '0');

                let timeStr = `${displayHStr}:${displayM} ${ampm}`;

                // If the selected date is today, block slots that are in the past
                let isPast = false;
                if (isToday) {
                    if (h < nowIST.getHours() || (h === nowIST.getHours() && m <= nowIST.getMinutes())) {
                        isPast = true;
                    }
                }

                if (!isPast && !bookedSlots.includes(timeStr)) {
                    if (h < 12 && !slots.morning.includes(timeStr)) slots.morning.push(timeStr);
                    if (h >= 12 && !slots.evening.includes(timeStr)) slots.evening.push(timeStr);
                }


                current.setMinutes(current.getMinutes() + SLOT_INTERVAL_MINS);
            }
        });

        return slots;
    };

    const findFirstAvailableDate = () => {
        const today = new Date().toISOString().split('T')[0];
        const tomorrow = new Date(Date.now() + 86400000).toISOString().split('T')[0];

        // If today is selected, check if it has slots. 
        // If not, we don't automatically change the state (that's jarring), 
        // but we can suggest tomorrow in the UI.
        return tomorrow;
    };

    const slotsAvailable = generateSlots();
    const isToday = new Date().toISOString().split('T')[0] === form.appointment_date;
    const noSlotsToday = isToday && slotsAvailable.morning.length === 0 && slotsAvailable.evening.length === 0;

    if (booked) {
        return (
            <div style={{ maxWidth: 560, margin: '0 auto' }}>
                <div className="card">
                    <div style={{ padding: '48px 36px', textAlign: 'center' }}>
                        <div style={{ width: 80, height: 80, borderRadius: '50%', background: '#d1fae5', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 24px', fontSize: 36 }}>
                            ✅
                        </div>
                        <h2 style={{ fontSize: 26, fontWeight: 800, color: 'var(--slate-900)', marginBottom: 8 }}>
                            {rescheduleId ? 'Rescheduled Successfully!' : 'Appointment Booked!'}
                        </h2>
                        <p style={{ color: 'var(--slate-500)', marginBottom: 28 }}>
                            {rescheduleId ? 'No additional payment required. Your updated time is confirmed.' : 'Your confirmation has been sent to your email.'}
                        </p>

                        <div style={{ background: 'var(--slate-50)', borderRadius: 12, padding: '20px 24px', textAlign: 'left', marginBottom: 28 }}>
                            {[
                                { l: 'Queue Number', v: `#${booked.queue_position}` },
                                { l: 'Date', v: booked.appointment_date },
                                { l: 'Time', v: booked.appointment_time },
                                { l: 'Est. Wait', v: `${booked.estimated_wait_minutes} mins` },
                            ].map(r => (
                                <div key={r.l} style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid var(--slate-200)', fontSize: 14 }}>
                                    <span style={{ color: 'var(--slate-500)' }}>{r.l}</span>
                                    <span style={{ fontWeight: 700, color: 'var(--slate-900)', textTransform: 'capitalize' }}>{r.v}</span>
                                </div>
                            ))}
                        </div>

                        <div style={{ display: 'flex', gap: 12, justifyContent: 'center' }}>
                            <button className="btn btn-outline" onClick={() => { setBooked(null); setSelectedDoc(null); setForm({ doctor_id: '', appointment_date: '', appointment_time: '', reason: '', is_emergency: false, is_maternity: false }); }}>
                                Book Another
                            </button>
                            <a href="/patient/queue" className="btn btn-primary">View Queue Status</a>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div>
            <div style={{ marginBottom: 24 }}>
                <h2 className="section-title">Book OPD Appointment</h2>
                <p className="section-sub">Select a doctor and book your consultation slot</p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: !selectedDoc ? '1fr' : '1fr 380px', gap: 24, alignItems: 'start' }}>
                {/* Doctor List */}
                <div>
                    <div style={{ marginBottom: 16 }}>
                        <div className="input-group">
                            <Search className="input-icon-left" size={16} />
                            <input
                                className="form-input"
                                placeholder="Search by name or specialization…"
                                value={search}
                                onChange={e => setSearch(e.target.value)}
                            />
                        </div>
                    </div>

                    {loading ? (
                        <div style={{ textAlign: 'center', padding: 40 }}>
                            <div className="spinner spinner-dark" style={{ margin: '0 auto' }} />
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                            {filtered.map(doc => (
                                <div key={doc.id}
                                    onClick={() => selectDoctor(doc)}
                                    style={{
                                        background: 'white', border: `2px solid ${selectedDoc?.id === doc.id ? 'var(--navy-500)' : 'var(--slate-200)'}`,
                                        borderRadius: 14, padding: '18px 20px', cursor: 'pointer', transition: 'all 0.2s',
                                        display: 'flex', alignItems: 'center', gap: 16,
                                    }}>
                                    <div className="avatar avatar-lg">{(doc.full_name || 'DR').slice(0, 2).toUpperCase()}</div>
                                    <div style={{ flex: 1 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
                                            <span style={{ fontWeight: 700, fontSize: 16 }}>Dr. {doc.full_name || 'Unknown'}</span>
                                            <span className={`badge badge-${doc.is_available ? 'green' : 'red'}`}>
                                                {doc.is_available ? 'Available' : 'Busy'}
                                            </span>
                                        </div>
                                        <p style={{ fontSize: 13, color: 'var(--slate-500)', margin: 0 }}>
                                            {doc.specialization} {doc.department ? `· ${doc.department}` : ''} · {doc.experience_years}yr exp
                                        </p>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6 }}>
                                            <Star size={12} color="#f59e0b" fill="#f59e0b" />
                                            <span style={{ fontSize: 12, color: 'var(--slate-600)', fontWeight: 600 }}>{doc.rating || '4.5'}</span>
                                            <span style={{ fontSize: 12, color: 'var(--slate-400)' }}>· ₹{doc.consultation_fee || '300'} fee</span>
                                        </div>
                                    </div>
                                    {selectedDoc?.id === doc.id && (
                                        <div style={{ width: 24, height: 24, borderRadius: '50%', background: 'var(--navy-500)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0, color: 'white', fontSize: 13 }}>✓</div>
                                    )}
                                </div>
                            ))}
                            {filtered.length === 0 && (
                                <div style={{ textAlign: 'center', padding: '48px 24px' }}>
                                    <Stethoscope size={40} color="var(--slate-300)" style={{ margin: '0 auto 12px' }} />
                                    <p className="text-muted">No doctors found matching "{search}"</p>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Booking form */}
                {selectedDoc && (
                    <div className="card" style={{ position: 'sticky', top: 80 }}>
                        <div className="card-header">
                            <div>
                                <div className="card-title">Book Appointment</div>
                                <div className="card-subtitle">Dr. {selectedDoc.full_name}</div>
                            </div>
                        </div>
                        <form onSubmit={submit} className="card-body">
                            <div className="form-group">
                                <label className="form-label">Date <span className="required">*</span></label>
                                <input type="date" name="appointment_date" value={form.appointment_date}
                                    onChange={e => setForm(f => ({ ...f, appointment_date: e.target.value }))}
                                    className="form-input" min={new Date().toISOString().split('T')[0]} required />
                            </div>

                            <div className="form-group">
                                <label className="form-label">Time Slot <span className="required">*</span></label>

                                {form.appointment_date ? (
                                    <>
                                        {noSlotsToday && (
                                            <div style={{ background: '#fffbeb', border: '1px solid #fef3c7', padding: '12px', borderRadius: '10px', marginBottom: '16px', fontSize: '12px', color: '#92400e', display: 'flex', gap: '8px', alignItems: 'center' }}>
                                                <Clock size={14} />
                                                <span>No slots available today. Try selecting tomorrow's date.</span>
                                            </div>
                                        )}

                                        {slotsAvailable.morning.length === 0 && slotsAvailable.evening.length === 0 && !noSlotsToday ? (
                                            <div style={{ color: 'var(--red-600)', fontSize: 14 }}>
                                                Doctor is not available on this day. Please select a different date.
                                            </div>
                                        ) : (
                                            <>
                                                {slotsAvailable.morning.length > 0 && (
                                                    <>
                                                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--slate-500)', marginBottom: 8, marginTop: 4 }}>Morning Session</div>
                                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 8, marginBottom: 16 }}>
                                                            {slotsAvailable.morning.map(s => {
                                                                const isBooked = bookedSlots.includes(s);
                                                                return (
                                                                    <button key={s} type="button"
                                                                        disabled={isBooked}
                                                                        onClick={() => setForm(f => ({ ...f, appointment_time: s }))}
                                                                        className="btn btn-sm"
                                                                        style={{
                                                                            background: isBooked ? '#f1f5f9' : (form.appointment_time === s ? 'var(--navy-600)' : 'white'),
                                                                            color: isBooked ? '#94a3b8' : (form.appointment_time === s ? 'white' : 'var(--slate-700)'),
                                                                            border: `1.5px solid ${form.appointment_time === s ? 'var(--navy-600)' : (isBooked ? '#f1f5f9' : 'var(--slate-200)')}`,
                                                                            fontSize: 12,
                                                                            cursor: isBooked ? 'not-allowed' : 'pointer',
                                                                            opacity: isBooked ? 0.7 : 1
                                                                        }}>
                                                                        {s}
                                                                        {isBooked && <div style={{ fontSize: '9px', fontWeight: 400 }}>Booked</div>}
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                    </>
                                                )}

                                                {slotsAvailable.evening.length > 0 && (
                                                    <>
                                                        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--slate-500)', marginBottom: 8 }}>Evening Session</div>
                                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 8 }}>
                                                            {slotsAvailable.evening.map(s => {
                                                                const isBooked = bookedSlots.includes(s);
                                                                return (
                                                                    <button key={s} type="button"
                                                                        disabled={isBooked}
                                                                        onClick={() => setForm(f => ({ ...f, appointment_time: s }))}
                                                                        className="btn btn-sm"
                                                                        style={{
                                                                            background: isBooked ? '#f1f5f9' : (form.appointment_time === s ? 'var(--navy-600)' : 'white'),
                                                                            color: isBooked ? '#94a3b8' : (form.appointment_time === s ? 'white' : 'var(--slate-700)'),
                                                                            border: `1.5px solid ${form.appointment_time === s ? 'var(--navy-600)' : (isBooked ? '#f1f5f9' : 'var(--slate-200)')}`,
                                                                            fontSize: 12,
                                                                            cursor: isBooked ? 'not-allowed' : 'pointer',
                                                                            opacity: isBooked ? 0.7 : 1
                                                                        }}>
                                                                        {s}
                                                                        {isBooked && <div style={{ fontSize: '9px', fontWeight: 400 }}>Booked</div>}
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                    </>
                                                )}
                                            </>
                                        )}
                                    </>
                                ) : (
                                    <div style={{ color: 'var(--slate-500)', fontSize: 14 }}>
                                        Please select a date first
                                    </div>
                                )}
                            </div>

                            <div className="form-group">
                                <label className="form-label">Reason for Visit <span className="required">*</span></label>
                                <textarea name="reason" value={form.reason} onChange={e => setForm(f => ({ ...f, reason: e.target.value }))}
                                    className="form-textarea" placeholder="Briefly describe your symptoms…" style={{ minHeight: 80 }} required />
                            </div>


                            <button type="submit" className="btn btn-primary w-full" disabled={booking}>
                                {booking ? <span className="spinner" /> : null}
                                {booking ? 'Processing…' : (rescheduleId ? '♻️ Complete Reschedule (Free)' : '📅 Confirm Appointment')}
                            </button>
                        </form>
                    </div>
                )}
            </div>
        </div>
    );
}
