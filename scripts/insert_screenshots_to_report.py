import os
import shutil
import docx
from docx.shared import Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCX_PATH = os.path.join(BASE_DIR, 'docs', 'Project_Report_Hybrid_Cloud_Bursting.docx')
BACKUP_PATH = os.path.join(BASE_DIR, 'docs', 'Project_Report_Hybrid_Cloud_Bursting.backup.docx')
SCREENSHOTS_DIR = os.path.join(BASE_DIR, 'docs', 'screenshots')

REPLACEMENTS = [
    {
        'tag': 'SCREENSHOT 1',
        'image': os.path.join(SCREENSHOTS_DIR, 'figure2_steady_state_dashboard.png'),
        'width': Inches(6.0),
        'figure': 'Figure 2'
    },
    {
        'tag': 'SCREENSHOT 2',
        'image': os.path.join(SCREENSHOTS_DIR, 'figure3_sudden_spike_dashboard.png'),
        'width': Inches(6.0),
        'figure': 'Figure 3'
    },
    {
        'tag': 'SCREENSHOT 3',
        'image': os.path.join(SCREENSHOTS_DIR, 'figure4_terminal_3x3_experiments.png'),
        'width': Inches(5.8),
        'figure': 'Figure 4'
    },
    {
        'tag': 'SCREENSHOT 4',
        'image': os.path.join(SCREENSHOTS_DIR, 'figure5_cloudwatch_lambda_logs.png'),
        'width': Inches(6.0),
        'figure': 'Figure 5'
    },
    {
        'tag': 'SCREENSHOT 5',
        'image': os.path.join(SCREENSHOTS_DIR, 'figure6_emergency_kill_switch.png'),
        'width': Inches(5.6),
        'figure': 'Figure 6'
    }
]

def main():
    if not os.path.exists(BACKUP_PATH):
        shutil.copyfile(DOCX_PATH, BACKUP_PATH)
        print(f"Backed up original report to: {os.path.basename(BACKUP_PATH)}")

    doc = docx.Document(DOCX_PATH)
    
    replaced_count = 0
    for item in REPLACEMENTS:
        tag = item['tag']
        img_path = item['image']
        width = item['width']
        fig_name = item['figure']
        
        target_tbl = None
        for t in doc.tables:
            for row in t.rows:
                for cell in row.cells:
                    if tag in cell.text:
                        target_tbl = t
                        break
                if target_tbl:
                    break
            if target_tbl:
                break
        
        if target_tbl:
            p = doc.add_paragraph()
            p.alignment = WD_ALIGN_PARAGRAPH.CENTER
            p.paragraph_format.space_before = docx.shared.Pt(8)
            p.paragraph_format.space_after = docx.shared.Pt(4)
            r = p.add_run()
            r.add_picture(img_path, width=width)
            
            # Place the new paragraph right before the table
            target_tbl._tbl.addprevious(p._element)
            
            # Remove the placeholder table
            parent = target_tbl._tbl.getparent()
            parent.remove(target_tbl._tbl)
            
            print(f"✔ Replaced [{tag}] with {os.path.basename(img_path)} for {fig_name}")
            replaced_count += 1
        else:
            print(f"⚠ Could not find placeholder for [{tag}]")

    doc.save(DOCX_PATH)
    print(f"\nSuccessfully saved updated Word Document: {DOCX_PATH}")
    print(f"Total screenshots inserted: {replaced_count}/5")

if __name__ == '__main__':
    main()
