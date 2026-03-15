// Heavy libraries loaded dynamically to reduce initial bundle size
import { saveAs } from 'file-saver';
import { fetchWithAuth } from '../utils/fetchWithAuth';

class ReportService {
  constructor() {
    this.reportTypes = {
      EXCEL: 'excel',
      PDF: 'pdf',
      CSV: 'csv',
      JSON: 'json'
    };
  }

  // Generate comprehensive report data
  async generateReportData() {
    try {
      const [devices, logs, statistics] = await Promise.all([
        fetchWithAuth('/api/devices').then(res => res.json()).catch(() => []),
        fetchWithAuth('/api/logs?limit=1000').then(res => res.json()).catch(() => []),
        fetchWithAuth('/api/devices/statistics').then(res => res.json()).catch(() => ({}))
      ]);

      return {
        timestamp: new Date().toISOString(),
        devices,
        logs,
        statistics,
        summary: {
          totalDevices: devices.length,
          onlineDevices: devices.filter(d => d.isOnline).length,
          offlineDevices: devices.filter(d => !d.isOnline).length,
          totalLogs: logs.length,
          averageCPU: statistics.averageCPU || 0,
          averageMemory: statistics.averageMemory || 0,
          labs: statistics.labs || {}
        }
      };
    } catch (error) {
      console.error('Error generating report data:', error);
      throw error;
    }
  }

  // Export to Excel using ExcelJS (safer alternative to xlsx)
  async exportToExcel(data) {
    const ExcelJS = (await import('exceljs')).default;
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Lockstep';
    workbook.created = new Date();

    // Devices Sheet
    const devicesSheet = workbook.addWorksheet('Devices');
    devicesSheet.columns = [
      { header: 'Device Name', key: 'name', width: 20 },
      { header: 'IP Address', key: 'ip', width: 15 },
      { header: 'Status', key: 'status', width: 10 },
      { header: 'CPU Usage (%)', key: 'cpu', width: 15 },
      { header: 'Memory Usage (%)', key: 'memory', width: 15 },
      { header: 'Disk Usage (%)', key: 'diskUsage', width: 15 },
      { header: 'Uptime (hours)', key: 'uptime', width: 15 },
      { header: 'Process Count', key: 'processCount', width: 15 },
      { header: 'Last Seen', key: 'lastSeen', width: 20 },
      { header: 'Blocked Websites', key: 'blockedWebsites', width: 15 },
      { header: 'Blocked Processes', key: 'blockedProcesses', width: 15 },
      { header: 'Exam Mode', key: 'examMode', width: 12 }
    ];

    data.devices.forEach(device => {
      devicesSheet.addRow({
        name: device.name,
        ip: device.ip,
        status: device.isOnline ? 'Online' : 'Offline',
        cpu: device.cpu || 0,
        memory: device.memory || 0,
        diskUsage: device.diskUsage || 0,
        uptime: device.uptime ? Math.floor(device.uptime / 3600) : 0,
        processCount: device.processes ? device.processes.length : 0,
        lastSeen: device.lastSeen ? new Date(device.lastSeen).toLocaleString() : 'Never',
        blockedWebsites: device.blocklist ? device.blocklist.length : 0,
        blockedProcesses: device.procList ? device.procList.length : 0,
        examMode: device.examMode ? 'Yes' : 'No'
      });
    });

    // Style header row
    devicesSheet.getRow(1).font = { bold: true };
    devicesSheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' }
    };

    // Logs Sheet
    const logsSheet = workbook.addWorksheet('Activity Logs');
    logsSheet.columns = [
      { header: 'Timestamp', key: 'timestamp', width: 20 },
      { header: 'Device', key: 'device', width: 20 },
      { header: 'Type', key: 'type', width: 15 },
      { header: 'Message', key: 'message', width: 40 },
      { header: 'Details', key: 'details', width: 40 }
    ];

    data.logs.forEach(log => {
      logsSheet.addRow({
        timestamp: new Date(log.timestamp).toLocaleString(),
        device: log.deviceId ? `Device ${log.deviceId}` : 'System',
        type: log.type,
        message: log.message,
        details: log.details ? JSON.stringify(log.details) : ''
      });
    });

    logsSheet.getRow(1).font = { bold: true };
    logsSheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' }
    };

    // Statistics Sheet
    const statsSheet = workbook.addWorksheet('Statistics');
    statsSheet.columns = [
      { header: 'Metric', key: 'metric', width: 30 },
      { header: 'Value', key: 'value', width: 20 }
    ];

    const statsData = [
      { metric: 'Total Devices', value: data.summary.totalDevices },
      { metric: 'Online Devices', value: data.summary.onlineDevices },
      { metric: 'Offline Devices', value: data.summary.offlineDevices },
      { metric: 'Average CPU Usage (%)', value: data.summary.averageCPU.toFixed(2) },
      { metric: 'Average Memory Usage (%)', value: data.summary.averageMemory.toFixed(2) },
      { metric: 'Total Activity Logs', value: data.summary.totalLogs }
    ];

    statsData.forEach(stat => statsSheet.addRow(stat));

    statsSheet.getRow(1).font = { bold: true };
    statsSheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF4472C4' }
    };

    // Generate and download file
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    saveAs(blob, `Lockstep_Report_${new Date().toISOString().split('T')[0]}.xlsx`);
  }

  // Export to PDF
  async exportToPDF(data) {
    const { jsPDF } = await import('jspdf');
    const pdf = new jsPDF('p', 'mm', 'a4');
    const pageWidth = pdf.internal.pageSize.getWidth();
    const margin = 20;
    let yPosition = 20;

    // Title
    pdf.setFontSize(20);
    pdf.setFont('helvetica', 'bold');
    pdf.text('Icywall LockStep System Report', pageWidth / 2, yPosition, { align: 'center' });
    yPosition += 15;

    // Timestamp
    pdf.setFontSize(12);
    pdf.setFont('helvetica', 'normal');
    pdf.text(`Generated on: ${new Date().toLocaleString()}`, pageWidth / 2, yPosition, { align: 'center' });
    yPosition += 20;

    // Summary Section
    pdf.setFontSize(16);
    pdf.setFont('helvetica', 'bold');
    pdf.text('System Summary', margin, yPosition);
    yPosition += 10;

    pdf.setFontSize(10);
    pdf.setFont('helvetica', 'normal');
    pdf.text(`Total Devices: ${data.summary.totalDevices}`, margin, yPosition);
    yPosition += 6;
    pdf.text(`Online Devices: ${data.summary.onlineDevices}`, margin, yPosition);
    yPosition += 6;
    pdf.text(`Offline Devices: ${data.summary.offlineDevices}`, margin, yPosition);
    yPosition += 6;
    pdf.text(`Average CPU Usage: ${data.summary.averageCPU}%`, margin, yPosition);
    yPosition += 6;
    pdf.text(`Average Memory Usage: ${data.summary.averageMemory}%`, margin, yPosition);
    yPosition += 15;

    // Device List
    pdf.setFontSize(16);
    pdf.setFont('helvetica', 'bold');
    pdf.text('Device Details', margin, yPosition);
    yPosition += 10;

    pdf.setFontSize(8);
    pdf.setFont('helvetica', 'normal');

    // Table headers
    const headers = ['Name', 'IP', 'Status', 'CPU%', 'Memory%'];
    const colWidths = [50, 35, 25, 20, 25];
    let xPos = margin;

    headers.forEach((header, index) => {
      pdf.setFont('helvetica', 'bold');
      pdf.text(header, xPos, yPosition);
      xPos += colWidths[index];
    });

    yPosition += 5;

    // Device rows
    data.devices.slice(0, 20).forEach(device => { // Limit to 20 devices per page
      if (yPosition > 250) {
        pdf.addPage();
        yPosition = 20;
      }

      xPos = margin;
      pdf.setFont('helvetica', 'normal');
      pdf.text(device.name.substring(0, 20), xPos, yPosition);
      xPos += colWidths[0];
      pdf.text(device.ip, xPos, yPosition);
      xPos += colWidths[1];
      pdf.text(device.isOnline ? 'Online' : 'Offline', xPos, yPosition);
      xPos += colWidths[2];
      pdf.text(`${device.cpu || 0}%`, xPos, yPosition);
      xPos += colWidths[3];
      pdf.text(`${device.memory || 0}%`, xPos, yPosition);
      yPosition += 5;
    });

    // Generate and download file
    pdf.save(`Lockstep_Report_${new Date().toISOString().split('T')[0]}.pdf`);
  }

  // Export to CSV
  async exportToCSV(data) {
    // Devices CSV
  const devicesHeaders = ['Device Name', 'IP Address', 'Status', 'CPU (%)', 'Memory (%)', 'Last Seen'];
    const devicesCSV = [
      devicesHeaders.join(','),
      ...data.devices.map(device => [
  `"${device.name}"`,
  device.ip,
  device.isOnline ? 'Online' : 'Offline',
  device.cpu || 0,
  device.memory || 0,
  device.lastSeen ? new Date(device.lastSeen).toLocaleString() : 'Never'
      ].join(','))
    ].join('\n');

    const devicesBlob = new Blob([devicesCSV], { type: 'text/csv;charset=utf-8;' });
    saveAs(devicesBlob, `Lockstep_Devices_${new Date().toISOString().split('T')[0]}.csv`);

    // Logs CSV
    const logsHeaders = ['Timestamp', 'Type', 'Message', 'Device'];
    const logsCSV = [
      logsHeaders.join(','),
      ...data.logs.map(log => [
        new Date(log.timestamp).toLocaleString(),
        log.type,
        `"${log.message}"`,
        log.deviceId ? `Device ${log.deviceId}` : 'System'
      ].join(','))
    ].join('\n');

    const logsBlob = new Blob([logsCSV], { type: 'text/csv;charset=utf-8;' });
    saveAs(logsBlob, `Lockstep_Logs_${new Date().toISOString().split('T')[0]}.csv`);
  }

  // Export to JSON
  async exportToJSON(data) {
    const jsonBlob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    saveAs(jsonBlob, `Lockstep_Report_${new Date().toISOString().split('T')[0]}.json`);
  }

  // Main export function
  async exportReport(type) {
    try {
      const data = await this.generateReportData();
      
      switch (type) {
        case this.reportTypes.EXCEL:
          await this.exportToExcel(data);
          break;
        case this.reportTypes.PDF:
          await this.exportToPDF(data);
          break;
        case this.reportTypes.CSV:
          await this.exportToCSV(data);
          break;
        case this.reportTypes.JSON:
          await this.exportToJSON(data);
          break;
        default:
          throw new Error(`Unsupported report type: ${type}`);
      }
      
      return { success: true, message: `Report exported successfully as ${type.toUpperCase()}` };
    } catch (error) {
      console.error('Export error:', error);
      return { success: false, message: `Failed to export report: ${error.message}` };
    }
  }
}

export default new ReportService(); 